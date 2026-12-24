<script setup lang="ts">
import { computed } from "vue";
import {
  TIME_RANGE_PRESETS,
  resolveUtcTimeWindow,
  windowRangeText,
} from "../utils/timeWindow";

const props = withDefaults(
  defineProps<{
    modelValue: number;
    presets?: number[];
    from?: string;
    to?: string;
    formatPreset?: (days: number) => string;
    formatWindow?: (from: string, to: string, days: number) => string;
    disabled?: boolean;
    size?: "sm" | "md";
    ariaLabel?: string;
    testId?: string;
  }>(),
  {
    presets: () => [...TIME_RANGE_PRESETS],
    from: undefined,
    to: undefined,
    formatPreset: (days: number) => `${days}d`,
    formatWindow: (from: string, to: string) => windowRangeText(from, to),
    disabled: false,
    size: "md",
    ariaLabel: "Time range",
    testId: "time-range-filter",
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: number];
  change: [value: number];
}>();

const localWindow = computed(() => resolveUtcTimeWindow(props.modelValue));
const displayFrom = computed(() => props.from ?? localWindow.value.from);
const displayTo = computed(() => props.to ?? localWindow.value.to);
const displayWindow = computed(() =>
  props.formatWindow(displayFrom.value, displayTo.value, props.modelValue),
);

function select(value: number) {
  if (props.disabled || value === props.modelValue) return;
  emit("update:modelValue", value);
  emit("change", value);
}
</script>

<template>
  <div
    class="time-range-filter"
    :class="`time-range-filter--${props.size}`"
    :data-test="props.testId"
  >
    <div class="sl-segmented" role="radiogroup" :aria-label="props.ariaLabel">
      <button
        v-for="preset in props.presets"
        :key="preset"
        type="button"
        role="radio"
        class="sl-segmented__item"
        :class="{ 'is-active': preset === props.modelValue }"
        :aria-checked="preset === props.modelValue ? 'true' : 'false'"
        :disabled="props.disabled"
        :data-test="`time-range-option-${preset}`"
        @click="select(preset)"
      >
        {{ props.formatPreset(preset) }}
      </button>
    </div>
    <span class="time-range-filter__window" data-test="time-range-window">
      {{ displayWindow }}
    </span>
  </div>
</template>
