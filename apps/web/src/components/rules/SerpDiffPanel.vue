<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { SerpItemDiff, SerpQueryDiff, SerpRuleHit } from "../../api/types";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { formatRulePayload } from "../../utils/ruleFormat";

const props = withDefaults(
  defineProps<{
    queries: SerpQueryDiff[];
    title?: string;
    compact?: boolean;
  }>(),
  {
    title: "",
    compact: false,
  },
);

const { t, te } = useI18n();
const selectedIndex = ref(0);

watch(
  () => props.queries.length,
  (length) => {
    if (selectedIndex.value >= length) selectedIndex.value = 0;
  },
);

const selected = computed<SerpQueryDiff | null>(
  () => props.queries[selectedIndex.value] ?? props.queries[0] ?? null,
);

const beforeRows = computed<SerpItemDiff[]>(() => {
  const query = selected.value;
  if (!query) return [];
  const rows = [
    ...query.items.filter((item) => item.before_rank !== null),
    ...query.blocked_items,
  ];
  return rows.sort(
    (left, right) => (left.before_rank ?? 9999) - (right.before_rank ?? 9999),
  );
});

const afterRows = computed<SerpItemDiff[]>(() => {
  const query = selected.value;
  if (!query) return [];
  return [...query.items]
    .filter((item) => item.after_rank !== null)
    .sort((left, right) => (left.after_rank ?? 9999) - (right.after_rank ?? 9999));
});

function movementTone(movement: SerpItemDiff["movement"]): StatusTone {
  if (movement === "up" || movement === "new") return "success";
  if (movement === "down") return "warning";
  if (movement === "blocked") return "danger";
  return "neutral";
}

function movementLabel(item: SerpItemDiff): string {
  if (item.movement === "up" && item.rank_delta !== null) {
    return `↑${Math.abs(item.rank_delta)}`;
  }
  if (item.movement === "down" && item.rank_delta !== null) {
    return `↓${Math.abs(item.rank_delta)}`;
  }
  return t(`serpDiff.movements.${item.movement}`);
}

function scoreDelta(item: SerpItemDiff): string {
  if (item.score_delta === null) return "";
  const sign = item.score_delta > 0 ? "+" : "";
  return `${sign}${item.score_delta.toFixed(3)}`;
}

function ruleTypeLabel(type: string): string {
  const key = `rules.ruleTypes.${type}`;
  return te(key) ? t(key) : type;
}

function ruleHitLabel(hit: SerpRuleHit): string {
  if (hit.payload && typeof hit.payload === "object") {
    const summary = formatRulePayload(
      { type: hit.type, payload: hit.payload },
      (key, params) => t(key, params ?? {}),
    );
    if (summary && summary !== "—") return summary;
  }
  return `${ruleTypeLabel(hit.type)}${hit.match_pattern ? ` · ${hit.match_pattern}` : ""}`;
}

interface ConflictView {
  severity: "blocking" | "warning";
  code: string;
  ruleIds: string[];
  match: string;
  explanation: string;
}

const conflicts = computed<ConflictView[]>(() => {
  const query = selected.value;
  if (!query) return [];
  const out: ConflictView[] = [];
  const seen = new Set<string>();
  for (const group of [query.conflicts.blocking, query.conflicts.warnings, query.conflicts.conflicts]) {
    if (!Array.isArray(group)) continue;
    for (const raw of group) {
      if (!raw || typeof raw !== "object") continue;
      const record = raw as Record<string, unknown>;
      const code = typeof record.code === "string" ? record.code : "";
      const severity = record.severity === "blocking" ? "blocking" : "warning";
      const match = record.match && typeof record.match === "object"
        ? (record.match as Record<string, unknown>)
        : {};
      const mode = typeof match.mode === "string" ? match.mode : "";
      const pattern = typeof match.pattern === "string" ? match.pattern : "";
      const key = `${severity}:${code}:${mode}:${pattern}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const codeKey = `rules.sandbox.conflictLabels.${code}`;
      out.push({
        severity,
        code,
        ruleIds: Array.isArray(record.rule_ids)
          ? record.rule_ids.filter((id): id is string => typeof id === "string")
          : [],
        match: `${mode} ${pattern}`.trim(),
        explanation: code && te(codeKey) ? t(codeKey) : code || t("rules.sandbox.conflictUnknown"),
      });
    }
  }
  return out;
});
</script>

<template>
  <section class="diff-panel serp-diff-panel sl-card" :class="{ 'serp-diff-panel--compact': compact }">
    <header class="serp-diff-panel__head">
      <h3 v-if="title" class="serp-diff-panel__title">{{ title }}</h3>
      <div v-if="queries.length > 1" class="serp-diff-panel__tabs" role="tablist">
        <button
          v-for="(entry, index) in queries"
          :key="`${entry.query}-${index}`"
          type="button"
          class="serp-diff-panel__tab"
          :class="{ 'is-active': index === selectedIndex }"
          role="tab"
          :aria-selected="index === selectedIndex"
          :data-test="`serp-query-tab-${index}`"
          @click="selectedIndex = index"
        >
          {{ entry.query }}
        </button>
      </div>
    </header>

    <template v-if="selected">
      <div class="serp-diff-panel__query">
        <span class="serp-diff-panel__query-text">{{ selected.query }}</span>
        <span v-if="selected.effective_query !== selected.query" class="sl-field__hint">
          {{ t("serpDiff.effectiveQuery") }}: {{ selected.effective_query }}
        </span>
        <span v-if="selected.expanded_queries.length > 0" class="sl-field__hint">
          {{ t("serpDiff.expanded", { queries: selected.expanded_queries.join(", ") }) }}
        </span>
      </div>

      <div v-if="conflicts.length > 0" class="serp-diff-panel__conflicts" data-test="serp-diff-conflicts">
        <div v-for="(conflict, index) in conflicts" :key="index" class="serp-diff-panel__conflict">
          <StatusBadge
            :label="conflict.severity === 'blocking' ? t('rules.sandbox.conflictBlocking') : t('rules.sandbox.conflictWarning')"
            :tone="conflict.severity === 'blocking' ? 'danger' : 'warning'"
          />
          <span>{{ conflict.explanation }}</span>
          <span v-if="conflict.match" class="sl-field__hint">{{ conflict.match }}</span>
          <span v-if="conflict.ruleIds.length > 0" class="sl-field__hint">
            {{ conflict.ruleIds.join(", ") }}
          </span>
        </div>
      </div>

      <div class="serp-diff-panel__grid">
        <div class="serp-diff-panel__side serp-diff-panel__side--before">
          <span class="serp-diff-panel__label">{{ t("serpDiff.before") }}</span>
          <div v-if="beforeRows.length === 0" class="serp-diff-panel__empty">
            {{ t("serpDiff.emptySide") }}
          </div>
          <div
            v-for="item in beforeRows"
            :key="`before-${item.item_id}`"
            class="serp-diff-row"
            :class="`is-${item.movement}`"
            data-test="serp-before-item"
          >
            <span class="serp-diff-row__rank">{{ item.before_rank !== null ? `#${item.before_rank}` : "—" }}</span>
            <span class="serp-diff-row__main">
              <strong>{{ item.title }}</strong>
              <span v-if="item.before_score !== null" class="sl-field__hint">
                {{ t("serpDiff.score", { score: item.before_score.toFixed(3) }) }}
              </span>
              <span v-if="item.matched_rules.length > 0" class="serp-diff-row__rules">
                <StatusBadge
                  v-for="hit in item.matched_rules.slice(0, 3)"
                  :key="`${item.item_id}-${hit.scope}-${hit.rule_id}`"
                  :label="ruleHitLabel(hit)"
                  :title="hit.rule_id"
                  tone="info"
                />
              </span>
            </span>
            <StatusBadge :label="movementLabel(item)" :tone="movementTone(item.movement)" />
          </div>
        </div>

        <div class="serp-diff-panel__side serp-diff-panel__side--after">
          <span class="serp-diff-panel__label">{{ t("serpDiff.after") }}</span>
          <div v-if="afterRows.length === 0" class="serp-diff-panel__empty">
            {{ t("serpDiff.emptySide") }}
          </div>
          <div
            v-for="item in afterRows"
            :key="`after-${item.item_id}`"
            class="serp-diff-row"
            :class="`is-${item.movement}`"
            data-test="serp-after-item"
          >
            <span class="serp-diff-row__rank">{{ item.after_rank !== null ? `#${item.after_rank}` : "—" }}</span>
            <span class="serp-diff-row__main">
              <strong>{{ item.title }}</strong>
              <span class="serp-diff-row__meta">
                <span v-if="item.after_score !== null" class="sl-field__hint">
                  {{ t("serpDiff.score", { score: item.after_score.toFixed(3) }) }}
                </span>
                <span v-if="item.score_delta !== null" class="sl-field__hint">
                  {{ t("serpDiff.delta", { delta: scoreDelta(item) }) }}
                </span>
              </span>
              <span v-if="item.matched_rules.length > 0" class="serp-diff-row__rules">
                <StatusBadge
                  v-for="hit in item.matched_rules.slice(0, 3)"
                  :key="`${item.item_id}-${hit.scope}-${hit.rule_id}`"
                  :label="ruleHitLabel(hit)"
                  :title="hit.rule_id"
                  tone="info"
                />
              </span>
            </span>
            <StatusBadge :label="movementLabel(item)" :tone="movementTone(item.movement)" />
          </div>
        </div>
      </div>

      <div v-if="selected.blocked_items.length > 0" class="serp-diff-panel__blocked" data-test="serp-diff-blocked">
        <span class="serp-diff-panel__label">{{ t("serpDiff.blockedTitle") }}</span>
        <div v-for="item in selected.blocked_items" :key="`blocked-${item.item_id}`" class="serp-diff-row is-blocked">
          <span class="serp-diff-row__rank">{{ item.before_rank !== null ? `#${item.before_rank}` : "—" }}</span>
          <span class="serp-diff-row__main"><strong>{{ item.title }}</strong></span>
          <StatusBadge :label="t('serpDiff.movements.blocked')" tone="danger" />
        </div>
      </div>

      <p v-if="selected.policy_blocked" class="sl-form-error">{{ t("serpDiff.policyBlocked") }}</p>
    </template>
    <p v-else class="sl-card__description">{{ t("serpDiff.empty") }}</p>
  </section>
</template>

<style scoped>
.serp-diff-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.serp-diff-panel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.serp-diff-panel__title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
}

.serp-diff-panel__tabs {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.serp-diff-panel__tab {
  border: 1px solid var(--line);
  border-radius: var(--radius-full);
  background: var(--surface);
  color: var(--text-secondary);
  padding: 3px 10px;
  font-size: 12px;
  cursor: pointer;
}

.serp-diff-panel__tab.is-active {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-on-tint);
  font-weight: 600;
}

.serp-diff-panel__query {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 13px;
}

.serp-diff-panel__query-text {
  font-weight: 600;
  color: var(--text);
}

.serp-diff-panel__conflicts {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--warning-soft);
}

.serp-diff-panel__conflict {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
}

.serp-diff-panel__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-3);
}

.serp-diff-panel__side {
  display: flex;
  flex-direction: column;
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-inset);
  overflow: hidden;
}

.serp-diff-panel__label {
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

.serp-diff-panel__side--before .serp-diff-panel__label::before,
.serp-diff-panel__side--after .serp-diff-panel__label::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--danger);
}

.serp-diff-panel__side--after .serp-diff-panel__label::before {
  background: var(--success);
}

.serp-diff-panel__empty {
  padding: var(--space-3);
  font-size: 12px;
  color: var(--text-faint);
}

.serp-diff-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 9px 12px;
  border-bottom: 1px solid var(--line);
  font-size: 12.5px;
}

.serp-diff-row:last-child {
  border-bottom: none;
}

.serp-diff-row.is-blocked {
  opacity: 0.78;
  text-decoration: line-through;
}

.serp-diff-row__rank {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--text-muted);
  min-width: 28px;
}

.serp-diff-row__main {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1 1 auto;
  min-width: 0;
}

.serp-diff-row__meta,
.serp-diff-row__rules {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.serp-diff-panel__blocked {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--danger-soft);
  border-radius: var(--radius-md);
  overflow: hidden;
}

@media (max-width: 720px) {
  .serp-diff-panel__grid {
    grid-template-columns: 1fr;
  }
}
</style>
