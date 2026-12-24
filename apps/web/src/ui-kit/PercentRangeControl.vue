<script setup lang="ts">
import { computed } from "vue";

const props = withDefaults(
  defineProps<{
    startPct: number;
    endPct: number;
    min?: number;
    max?: number;
    step?: number;
    summary?: string;
    ariaLabel?: string;
    startLabel?: string;
    endLabel?: string;
    startInputTestId?: string;
    endInputTestId?: string;
    startSliderTestId?: string;
    endSliderTestId?: string;
    summaryTestId?: string;
    testId?: string;
  }>(),
  {
    min: 0,
    max: 100,
    step: 1,
    summary: "",
    ariaLabel: "Percentage range",
    startLabel: "Start %",
    endLabel: "End %",
    startInputTestId: "percent-range-start",
    endInputTestId: "percent-range-end",
    startSliderTestId: "percent-range-start-slider",
    endSliderTestId: "percent-range-end-slider",
    summaryTestId: "percent-range-summary",
    testId: "percent-range-control",
  },
);

const emit = defineEmits<{
  "update:startPct": [value: number];
  "update:endPct": [value: number];
  change: [value: { startPct: number; endPct: number }];
}>();

function clamp(value: number, lower: number, upper: number): number {
  return Math.min(upper, Math.max(lower, value));
}

function toNumber(raw: unknown, fallback: number): number {
  const parsed = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function safeStart(): number {
  return clamp(props.startPct, props.min, props.max);
}

function safeEnd(): number {
  return clamp(props.endPct, props.min, props.max);
}

function updateStart(raw: unknown) {
  const currentEnd = safeEnd();
  const nextStart = clamp(
    toNumber(raw, props.startPct),
    props.min,
    Math.min(currentEnd, props.max),
  );
  if (nextStart === props.startPct) return;
  emit("update:startPct", nextStart);
  emit("change", { startPct: nextStart, endPct: props.endPct });
}

function updateEnd(raw: unknown) {
  const currentStart = Math.min(safeStart(), safeEnd());
  const nextEnd = clamp(
    toNumber(raw, props.endPct),
    Math.max(currentStart, props.min),
    props.max,
  );
  if (nextEnd === props.endPct) return;
  emit("update:endPct", nextEnd);
  emit("change", { startPct: props.startPct, endPct: nextEnd });
}

function onStartInput(event: Event) {
  updateStart((event.target as HTMLInputElement).value);
}

function onEndInput(event: Event) {
  updateEnd((event.target as HTMLInputElement).value);
}

function toPercent(value: number): number {
  const span = props.max - props.min;
  if (span <= 0) return 0;
  return clamp(((value - props.min) / span) * 100, 0, 100);
}

const startPosition = computed(() => toPercent(Math.min(safeStart(), safeEnd())));
const endPosition = computed(() => toPercent(Math.max(safeStart(), safeEnd())));
const fillStyle = computed(() => ({
  left: `${startPosition.value}%`,
  width: `${Math.max(0, endPosition.value - startPosition.value)}%`,
}));
</script>

<template>
  <div class="percent-range-control" :data-test="props.testId">
    <div class="percent-range-control__track" role="group" :aria-label="props.ariaLabel">
      <span class="percent-range-control__rail" aria-hidden="true" />
      <span class="percent-range-control__fill" :style="fillStyle" aria-hidden="true" />
      <input
        type="range"
        class="percent-range-control__range percent-range-control__range--start"
        :min="props.min"
        :max="props.max"
        :step="props.step"
        :value="props.startPct"
        :aria-label="`${props.startLabel} ${props.ariaLabel}`"
        :data-test="props.startSliderTestId"
        @input="onStartInput"
      />
      <input
        type="range"
        class="percent-range-control__range percent-range-control__range--end"
        :min="props.min"
        :max="props.max"
        :step="props.step"
        :value="props.endPct"
        :aria-label="`${props.endLabel} ${props.ariaLabel}`"
        :data-test="props.endSliderTestId"
        @input="onEndInput"
      />
    </div>
    <div class="percent-range-control__inputs">
      <label class="percent-range-control__field">
        <span class="sl-field__label">{{ props.startLabel }}</span>
        <span class="percent-range-control__input-wrap">
          <input
            type="number"
            class="sl-input"
            :min="props.min"
            :max="props.max"
            :step="props.step"
            :value="props.startPct"
            :data-test="props.startInputTestId"
            @input="onStartInput"
          />
          <span class="percent-range-control__suffix" aria-hidden="true">%</span>
        </span>
      </label>
      <span class="percent-range-control__dash" aria-hidden="true">–</span>
      <label class="percent-range-control__field">
        <span class="sl-field__label">{{ props.endLabel }}</span>
        <span class="percent-range-control__input-wrap">
          <input
            type="number"
            class="sl-input"
            :min="props.min"
            :max="props.max"
            :step="props.step"
            :value="props.endPct"
            :data-test="props.endInputTestId"
            @input="onEndInput"
          />
          <span class="percent-range-control__suffix" aria-hidden="true">%</span>
        </span>
      </label>
    </div>
    <p
      v-if="props.summary || $slots.summary"
      class="percent-range-control__summary"
      :data-test="props.summaryTestId"
    >
      <slot name="summary">{{ props.summary }}</slot>
    </p>
  </div>
</template>
