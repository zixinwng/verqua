<script setup lang="ts">
type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
type ButtonSize = "sm" | "md";

const props = withDefaults(
  defineProps<{
    variant?: ButtonVariant;
    size?: ButtonSize;
    loading?: boolean;
    disabled?: boolean;
    type?: "button" | "submit";
    testId?: string;
  }>(),
  {
    variant: "secondary",
    size: "md",
    loading: false,
    disabled: false,
    type: "button",
  },
);

const emit = defineEmits<{
  click: [event: MouseEvent];
}>();
</script>

<template>
  <button
    class="sl-button"
    :class="[`sl-button--${props.variant}`, `sl-button--${props.size}`]"
    :type="props.type"
    :disabled="props.disabled || props.loading"
    :aria-busy="props.loading ? 'true' : undefined"
    :data-test="props.testId"
    @click="emit('click', $event)"
  >
    <span v-if="props.loading" class="sl-button__spinner" aria-hidden="true" />
    <slot />
  </button>
</template>
