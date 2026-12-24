<script setup lang="ts">
const props = withDefaults(
  defineProps<{
    title: string;
    description?: string;
    step?: string | number;
    testId?: string;
    collapsible?: boolean;
    defaultOpen?: boolean;
  }>(),
  {
    description: "",
    step: undefined,
    testId: undefined,
    collapsible: false,
    defaultOpen: false,
  },
);
</script>

<template>
  <details
    v-if="props.collapsible"
    class="sl-form-section sl-form-section--collapsible"
    :data-test="props.testId"
    :open="props.defaultOpen ? true : undefined"
  >
    <summary class="sl-form-section__head sl-form-section__summary">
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
    </summary>
    <div class="sl-form-section__body">
      <slot />
    </div>
  </details>
  <section v-else class="sl-form-section" :data-test="props.testId">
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
