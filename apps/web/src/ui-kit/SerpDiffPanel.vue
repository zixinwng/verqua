<script setup lang="ts">
import { computed } from "vue";

interface SerpDiffItemView {
  item_id: string;
  title: string;
  before_title?: string;
  after_title?: string;
  category?: string;
  brand?: string;
  price?: number;
  before_rank: number | null;
  after_rank: number | null;
  rank_delta: number | null;
  before_score: number | null;
  after_score: number | null;
  score_delta: number | null;
  movement: "up" | "down" | "new" | "blocked" | "dropped" | "same";
}

interface SerpRuleView {
  rule_id: string;
  type_label: string;
  summary?: string;
  ruleset_label?: string;
}

interface SerpWarningView {
  code: string;
  label: string;
}

interface SerpDiffLabels {
  changed: string;
  unchanged: string;
  before: string;
  after: string;
  effectiveQuery: string;
  expandedQueries: string;
  matchedRules: string;
  warnings: string;
  blockedItems: string;
  score: string;
  rank: string;
  empty: string;
  movements: {
    up: string;
    down: string;
    new: string;
    blocked: string;
    dropped: string;
    same: string;
  };
}

const props = withDefaults(
  defineProps<{
    title?: string;
    beforeLabel?: string;
    afterLabel?: string;
    effectiveQuery?: string;
    expandedQueries?: string[];
    items?: SerpDiffItemView[];
    rules?: SerpRuleView[];
    warnings?: SerpWarningView[];
    blockedItemIds?: string[];
    labels?: Partial<SerpDiffLabels>;
  }>(),
  {
    title: "",
    beforeLabel: "Before",
    afterLabel: "After",
    effectiveQuery: "",
    expandedQueries: () => [],
    items: () => [],
    rules: () => [],
    warnings: () => [],
    blockedItemIds: () => [],
    labels: () => ({}),
  },
);

const copy = computed<SerpDiffLabels>(() => ({
  changed: "Changed",
  unchanged: "Unchanged",
  before: "Before",
  after: "After",
  effectiveQuery: "Effective query",
  expandedQueries: "Expanded queries",
  matchedRules: "Matched rules",
  warnings: "Runtime warnings",
  blockedItems: "Blocked items",
  score: "Score",
  rank: "Rank",
  empty: "No items",
  ...props.labels,
  movements: {
    up: "up",
    down: "down",
    new: "new",
    blocked: "blocked",
    dropped: "dropped",
    same: "same",
    ...(props.labels?.movements ?? {}),
  },
}));

function compareRank(side: "before" | "after") {
  return (left: SerpDiffItemView, right: SerpDiffItemView): number => {
    const a = side === "before" ? left.before_rank : left.after_rank;
    const b = side === "before" ? right.before_rank : right.after_rank;
    return (a ?? Number.MAX_SAFE_INTEGER) - (b ?? Number.MAX_SAFE_INTEGER);
  };
}

const beforeItems = computed(() =>
  props.items
    .filter((item) => item.before_rank !== null)
    .sort(compareRank("before")),
);

const afterItems = computed(() =>
  props.items
    .filter((item) => item.after_rank !== null)
    .sort(compareRank("after")),
);

const changed = computed(
  () =>
    props.items.some((item) => item.movement !== "same") ||
    Boolean(props.effectiveQuery && props.effectiveQuery.trim() !== "" && props.expandedQueries.length > 0),
);

function movementLabel(item: SerpDiffItemView): string {
  const labels = copy.value.movements;
  if (item.movement === "up") {
    const delta = item.rank_delta !== null && item.rank_delta > 0 ? ` +${item.rank_delta}` : "";
    return `↑${delta}`;
  }
  if (item.movement === "down") {
    const delta = item.rank_delta !== null && item.rank_delta < 0 ? ` ${item.rank_delta}` : "";
    return `↓${delta}`;
  }
  return labels[item.movement];
}

function movementTone(item: SerpDiffItemView): string {
  if (item.movement === "up" || item.movement === "new") return "serp-diff__movement--positive";
  if (item.movement === "down" || item.movement === "blocked" || item.movement === "dropped") {
    return "serp-diff__movement--negative";
  }
  return "serp-diff__movement--same";
}

function formatScoreDelta(delta: number | null): string {
  if (delta === null) return "";
  const sign = delta > 0 ? "+" : "";
  return `Δ ${sign}${Math.round(delta * 1000) / 1000}`;
}
</script>

<template>
  <section class="diff-panel sl-card serp-diff" data-test="serp-diff-panel">
    <header v-if="props.title || changed" class="diff-panel__head">
      <h3 v-if="props.title" class="diff-panel__title">{{ props.title }}</h3>
      <span
        class="diff-panel__status"
        :class="changed ? 'diff-panel__status--changed' : 'diff-panel__status--same'"
      >
        {{ changed ? copy.changed : copy.unchanged }}
      </span>
    </header>

    <div v-if="props.effectiveQuery || props.expandedQueries.length > 0" class="serp-diff__meta">
      <span v-if="props.effectiveQuery" class="serp-diff__meta-item">
        <span class="serp-diff__meta-label">{{ copy.effectiveQuery }}:</span>
        <strong>{{ props.effectiveQuery }}</strong>
      </span>
      <span v-if="props.expandedQueries.length > 0" class="serp-diff__meta-item">
        <span class="serp-diff__meta-label">{{ copy.expandedQueries }}:</span>
        <span>{{ props.expandedQueries.join(", ") }}</span>
      </span>
    </div>

    <div class="diff-panel__grid">
      <div class="diff-panel__side diff-panel__side--before">
        <span class="diff-panel__label">{{ props.beforeLabel }}</span>
        <ol v-if="beforeItems.length > 0" class="serp-diff__list">
          <li
            v-for="item in beforeItems"
            :key="`before-${item.item_id}`"
            class="serp-diff__item"
            :data-test="`serp-diff-before-${item.item_id}`"
          >
            <span class="serp-diff__rank">#{{ item.before_rank }}</span>
            <span class="serp-diff__title">{{ item.before_title || item.title || item.item_id }}</span>
            <span class="serp-diff__id">{{ item.item_id }}</span>
            <span class="serp-diff__movement" :class="movementTone(item)">
              {{ movementLabel(item) }}
            </span>
            <span v-if="item.before_score !== null" class="serp-diff__score">
              {{ copy.score }} {{ Math.round(item.before_score * 1000) / 1000 }}
            </span>
          </li>
        </ol>
        <p v-else class="serp-diff__empty">{{ copy.empty }}</p>
      </div>

      <div class="diff-panel__side diff-panel__side--after">
        <span class="diff-panel__label">{{ props.afterLabel }}</span>
        <ol v-if="afterItems.length > 0" class="serp-diff__list">
          <li
            v-for="item in afterItems"
            :key="`after-${item.item_id}`"
            class="serp-diff__item"
            :data-test="`serp-diff-after-${item.item_id}`"
          >
            <span class="serp-diff__rank">#{{ item.after_rank }}</span>
            <span class="serp-diff__title">{{ item.after_title || item.title || item.item_id }}</span>
            <span class="serp-diff__id">{{ item.item_id }}</span>
            <span class="serp-diff__movement" :class="movementTone(item)">
              {{ movementLabel(item) }}
            </span>
            <span v-if="item.after_score !== null" class="serp-diff__score">
              {{ copy.score }} {{ Math.round(item.after_score * 1000) / 1000 }}
              <span v-if="item.score_delta !== null" class="serp-diff__delta">
                {{ formatScoreDelta(item.score_delta) }}
              </span>
            </span>
          </li>
        </ol>
        <p v-else class="serp-diff__empty">{{ copy.empty }}</p>
      </div>
    </div>

    <div v-if="props.rules.length > 0" class="sl-stack" data-test="serp-diff-rules">
      <span class="serp-diff__meta-label">{{ copy.matchedRules }}</span>
      <div class="sl-inline sl-wrap">
        <span
          v-for="rule in props.rules"
          :key="rule.rule_id"
          class="serp-diff__rule"
          :title="rule.rule_id"
          :data-test="`serp-rule-${rule.rule_id}`"
        >
          <strong>{{ rule.type_label }}</strong>
          <span v-if="rule.summary">{{ rule.summary }}</span>
          <span v-if="rule.ruleset_label" class="serp-diff__id">{{ rule.ruleset_label }}</span>
        </span>
      </div>
    </div>

    <div v-if="props.blockedItemIds.length > 0" class="sl-inline sl-wrap" data-test="serp-diff-blocked">
      <span class="serp-diff__meta-label">{{ copy.blockedItems }}:</span>
      <span v-for="id in props.blockedItemIds" :key="id" class="serp-diff__blocked-id">{{ id }}</span>
    </div>

    <div v-if="props.warnings.length > 0" class="sl-inline sl-wrap" data-test="serp-diff-warnings">
      <span class="serp-diff__meta-label">{{ copy.warnings }}:</span>
      <span v-for="warning in props.warnings" :key="warning.code" class="serp-diff__warning">
        {{ warning.label }}
      </span>
    </div>
  </section>
</template>

<style scoped>
.serp-diff {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.serp-diff__meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  font-size: 12px;
}

.serp-diff__meta-label {
  color: var(--text-muted);
  font-weight: 500;
}

.serp-diff__list {
  list-style: none;
  margin: 0;
  padding: var(--space-2);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.serp-diff__item {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface);
  font-size: 12px;
}

.serp-diff__rank {
  font-family: var(--font-mono);
  color: var(--text-muted);
  min-width: 28px;
}

.serp-diff__title {
  font-weight: 500;
  color: var(--text);
  flex: 1 1 140px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.serp-diff__id {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-faint);
}

.serp-diff__movement {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: var(--radius-pill);
  background: var(--surface-raised);
  color: var(--text-muted);
}

.serp-diff__movement--positive {
  background: var(--success-soft);
  color: var(--success);
}

.serp-diff__movement--negative {
  background: var(--danger-soft);
  color: var(--danger);
}

.serp-diff__score {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
}

.serp-diff__delta {
  color: var(--accent);
  margin-left: 4px;
}

.serp-diff__empty {
  margin: 0;
  padding: var(--space-3);
  color: var(--text-muted);
  font-size: 12px;
}

.serp-diff__rule {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: var(--surface-raised);
  font-size: 11px;
}

.serp-diff__blocked-id,
.serp-diff__warning {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: var(--radius-pill);
  background: var(--danger-soft);
  color: var(--danger);
}
</style>
