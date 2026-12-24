<script setup lang="ts">
const props = withDefaults(
  defineProps<{
    title: string;
    description?: string;
    step?: string | number;
    testId?: string;
  }>(),
  {
    description: "",
    step: undefined,
    testId: undefined,
  },
);
</script>

<template>
  <section class="sl-form-section" :data-test="props.testId">
    <header class="sl-form-section__head">
      <div class="sl-form-section__heading">
        <span v-if="props.step !== undefined" class="sl-form-section__step">
          {{ props.step }}
        </span>
        <div class="sl-form-section__titles">
          <h3 class="sl-form-section__title">{{ props.title }}</h3>
          <p v-if="props.description" class="sl-form-section__description">
            {{ props.description }}
          </p>
        </div>
      </div>
      <div v-if="$slots.actions" class="sl-form-section__actions">
        <slot name="actions" />
      </div>
    </header>
    <div class="sl-form-section__body">
      <slot />
    </div>
  </section>
</template>
