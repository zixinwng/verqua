<script setup lang="ts">
import { computed } from "vue";

const props = withDefaults(
  defineProps<{
    title?: string;
    beforeLabel?: string;
    afterLabel?: string;
    before: string;
    after: string;
  }>(),
  {
    title: "",
    beforeLabel: "Before",
    afterLabel: "After",
  },
);

const changed = computed(() => props.before !== props.after);
</script>

<template>
  <section class="diff-panel sl-card">
    <header v-if="props.title || changed" class="diff-panel__head">
      <h3 v-if="props.title" class="diff-panel__title">{{ props.title }}</h3>
      <span
        class="diff-panel__status"
        :class="changed ? 'diff-panel__status--changed' : 'diff-panel__status--same'"
      >
        {{ changed ? "Changed" : "Unchanged" }}
      </span>
    </header>
    <div class="diff-panel__grid">
      <div class="diff-panel__side diff-panel__side--before">
        <span class="diff-panel__label">{{ props.beforeLabel }}</span>
        <pre class="diff-panel__body">{{ props.before }}</pre>
      </div>
      <div class="diff-panel__side diff-panel__side--after">
        <span class="diff-panel__label">{{ props.afterLabel }}</span>
        <pre class="diff-panel__body">{{ props.after }}</pre>
      </div>
    </div>
  </section>
</template>

<style scoped>
.diff-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.diff-panel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.diff-panel__title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
}

.diff-panel__status {
  font-size: 11.5px;
  padding: 2px 8px;
  border-radius: var(--radius-pill);
  background: var(--surface-raised);
  color: var(--text-muted);
}

.diff-panel__status--changed {
  background: var(--warning-soft);
  color: var(--warning-on-tint);
}

.diff-panel__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-3);
}

.diff-panel__side {
  display: flex;
  flex-direction: column;
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-inset);
  overflow: hidden;
}

.diff-panel__label {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 12px;
  background: var(--surface-raised);
  border-bottom: 1px solid var(--line);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}

.diff-panel__label::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-faint);
  flex: 0 0 auto;
}

.diff-panel__side--before .diff-panel__label::before {
  background: var(--danger);
}

.diff-panel__side--after .diff-panel__label::before {
  background: var(--success);
}

.diff-panel__body {
  margin: 0;
  padding: var(--space-3);
  border: none;
  background: transparent;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.55;
  color: var(--text);
  white-space: pre-wrap;
  word-break: break-word;
  overflow: auto;
  max-height: 260px;
}

@media (max-width: 639px) {
  .diff-panel__grid {
    grid-template-columns: 1fr;
  }
}
</style>
