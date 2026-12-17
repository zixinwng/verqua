<script setup lang="ts">
export interface WorkflowStageItem {
  key: string;
  label: string;
  status: "done" | "current" | "upcoming";
}

defineProps<{
  stages: WorkflowStageItem[];
  hint?: string;
}>();
</script>

<template>
  <section class="sl-guide" data-test="workflow-guide">
    <div>
      <div class="sl-guide__steps">
        <span
          v-for="(stage, idx) in stages"
          :key="stage.key"
          class="sl-guide__step"
          :class="{
            'sl-guide__step--done': stage.status === 'done',
            'sl-guide__step--current': stage.status === 'current',
          }"
        >
          <span>{{ idx + 1 }}.</span>
          <span>{{ stage.label }}</span>
        </span>
      </div>
      <p v-if="hint" class="sl-guide__hint">{{ hint }}</p>
    </div>
    <div v-if="$slots.actions" class="sl-guide__actions">
      <slot name="actions" />
    </div>
  </section>
</template>
