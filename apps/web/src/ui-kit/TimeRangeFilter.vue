<script setup lang="ts">
import { computed } from "vue";
import { ElRadioButton, ElRadioGroup } from "element-plus";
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

function onGroupUpdate(value: string | number | boolean | undefined) {
  if (typeof value === "number") select(value);
}
</script>

<template>
  <div
    class="time-range-filter"
    :class="`time-range-filter--${props.size}`"
    :data-test="props.testId"
  >
    <ElRadioGroup
      :model-value="props.modelValue"
      :size="props.size === 'sm' ? 'small' : 'default'"
      class="time-range-filter__group"
      :aria-label="props.ariaLabel"
      :disabled="props.disabled"
      @update:model-value="onGroupUpdate"
    >
      <ElRadioButton
        v-for="preset in props.presets"
        :key="preset"
        :value="preset"
      >
        <span
          class="time-range-filter__option"
          :data-test="`time-range-option-${preset}`"
          role="radio"
          :aria-checked="preset === props.modelValue ? 'true' : 'false'"
          @click.stop="select(preset)"
        >
          {{ props.formatPreset(preset) }}
        </span>
      </ElRadioButton>
    </ElRadioGroup>
    <span class="time-range-filter__window" data-test="time-range-window">
      {{ displayWindow }}
    </span>
  </div>
</template>
