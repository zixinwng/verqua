<script setup lang="ts">
import { computed } from "vue";
import type { CascadeStage } from "./types";

const props = withDefaults(
  defineProps<{
    stages: CascadeStage[];
    title?: string;
  }>(),
  {
    title: "",
  },
);

const maximum = computed(() =>
  Math.max(1, ...props.stages.map((stage) => Math.max(0, stage.count))),
);

function widthOf(stage: CascadeStage): string {
  return `${Math.min(100, Math.max(0, (stage.count / maximum.value) * 100))}%`;
}

function ratioOf(index: number): string {
  if (index <= 0) return "100%";
  const first = props.stages[0]?.count ?? 0;
  const current = props.stages[index]?.count ?? 0;
  if (first <= 0) return "0%";
  return `${Math.round((current / first) * 100)}%`;
}
</script>

<template>
  <div class="cascade-funnel">
    <h3 v-if="props.title" class="cascade-funnel__title">{{ props.title }}</h3>
    <ol class="cascade-funnel__list">
      <li
        v-for="(stage, index) in props.stages"
        :key="stage.key ?? stage.label"
        class="cascade-funnel__stage"
      >
        <div class="cascade-funnel__head">
          <span class="cascade-funnel__label">{{ stage.label }}</span>
          <span class="cascade-funnel__count">
            {{ stage.count }}
            <small>{{ ratioOf(index) }}</small>
          </span>
        </div>
        <div class="cascade-funnel__track">
          <span
            class="cascade-funnel__bar"
            :class="`cascade-funnel__bar--${stage.tone ?? 'accent'}`"
            :style="{ width: widthOf(stage) }"
          />
        </div>
        <p v-if="stage.description" class="cascade-funnel__desc">{{ stage.description }}</p>
      </li>
    </ol>
  </div>
</template>

<style scoped>
.cascade-funnel {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.cascade-funnel__title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
}

.cascade-funnel__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.cascade-funnel__stage {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.cascade-funnel__head {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 12.5px;
  color: var(--text-muted);
}

.cascade-funnel__count {
  font-family: var(--font-mono);
  color: var(--text);
}

.cascade-funnel__count small {
  margin-left: 6px;
  color: var(--text-faint);
}

.cascade-funnel__track {
  height: 6px;
  border-radius: var(--radius-full);
  border: 1px solid var(--line);
  background: var(--surface-raised);
  overflow: hidden;
}

.cascade-funnel__bar {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--accent-fill);
}

.cascade-funnel__bar--success {
  background: var(--success);
}

.cascade-funnel__bar--warning {
  background: var(--warning-fill);
}

.cascade-funnel__bar--danger {
  background: var(--danger-fill);
}

.cascade-funnel__bar--info,
.cascade-funnel__bar--neutral {
  background: var(--info);
}

.cascade-funnel__desc {
  margin: 0;
  font-size: 12px;
  color: var(--text-faint);
}
</style>
