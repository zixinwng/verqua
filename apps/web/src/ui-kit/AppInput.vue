<script setup lang="ts">
const props = withDefaults(
  defineProps<{
    modelValue?: string | number;
    label?: string;
    type?: "text" | "password" | "email" | "number" | "url";
    placeholder?: string;
    disabled?: boolean;
    name?: string;
    autocomplete?: string;
    hint?: string;
    testId?: string;
  }>(),
  {
    modelValue: "",
    type: "text",
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();
</script>

<template>
  <label class="sl-field">
    <span v-if="props.label" class="sl-field__label">{{ props.label }}</span>
    <input
      class="sl-input"
      :type="props.type"
      :name="props.name"
      :placeholder="props.placeholder"
      :disabled="props.disabled"
      :autocomplete="props.autocomplete"
      :value="props.modelValue"
      :data-test="props.testId"
      @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)"
    />
    <span v-if="props.hint" class="sl-field__hint">{{ props.hint }}</span>
  </label>
</template>
