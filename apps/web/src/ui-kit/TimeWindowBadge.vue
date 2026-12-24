<script setup lang="ts">
const props = withDefaults(
  defineProps<{
    label: string;
    tone?: "window" | "snapshot";
    testId?: string;
  }>(),
  {
    tone: "window",
    testId: "time-window-badge",
  },
);
</script>

<template>
  <span
    class="sl-window-badge"
    :class="`sl-window-badge--${props.tone}`"
    :data-test="props.testId"
  >
    {{ props.label }}
  </span>
</template>
