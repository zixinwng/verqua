<script setup lang="ts">
import { computed } from "vue";

const props = withDefaults(
  defineProps<{
    title: string;
    open?: boolean;
    value?: unknown;
    testId?: string;
  }>(),
  {
    open: false,
    value: undefined,
    testId: undefined,
  },
);

const formatted = computed(() => {
  if (props.value === undefined) return "";
  try {
    return JSON.stringify(props.value, null, 2);
  } catch {
    return String(props.value);
  }
});
</script>

<template>
  <details
    class="sl-advanced-json"
    :data-test="props.testId"
    :open="props.open ? true : undefined"
  >
    <summary class="sl-advanced-json__summary">{{ props.title }}</summary>
    <div class="sl-advanced-json__body">
      <slot>
        <pre class="sl-advanced-json__pre">{{ formatted }}</pre>
      </slot>
    </div>
  </details>
</template>
