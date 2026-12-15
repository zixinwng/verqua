<script setup lang="ts">
const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    label?: string;
    disabled?: boolean;
    testId?: string;
  }>(),
  {
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
}>();
</script>

<template>
  <label class="sl-switch" :class="{ 'is-disabled': props.disabled }">
    <input
      class="sl-switch__input"
      type="checkbox"
      role="switch"
      :checked="props.modelValue"
      :disabled="props.disabled"
      :aria-checked="props.modelValue"
      :data-test="props.testId"
      @change="emit('update:modelValue', ($event.target as HTMLInputElement).checked)"
    />
    <span class="sl-switch__track" aria-hidden="true"><span class="sl-switch__thumb" /></span>
    <span v-if="props.label || $slots.default" class="sl-switch__label">
      <slot>{{ props.label }}</slot>
    </span>
  </label>
</template>
