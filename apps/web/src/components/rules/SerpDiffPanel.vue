<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { SerpItemDiff, SerpQueryDiff, SerpRuleHit } from "../../api/types";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { formatRulePayload } from "../../utils/ruleFormat";

interface SerpRuleDetailView {
  rule_id: string;
  type?: string;
  type_label?: string;
  label?: string;
  summary?: string;
  match_mode?: string;
  match_pattern?: string;
  payload?: Record<string, unknown> | null;
  priority?: number;
  ruleset_label?: string;
  ruleset_id?: string;
  ruleset_version?: string;
  group_name?: string | null;
}

type SerpMovementLabels = Partial<
  Record<SerpItemDiff["movement"], string>
>;

const props = withDefaults(
  defineProps<{
    queries: SerpQueryDiff[];
    title?: string;
    compact?: boolean;
    beforeLabel?: string;
    afterLabel?: string;
    rules?: SerpRuleDetailView[];
    ruleDetails?: SerpRuleDetailView[];
    movementLabels?: SerpMovementLabels;
    blocklistBlocked?: boolean;
    blocklistVersion?: string | null;
    selectedRuleId?: string | null;
  }>(),
  {
    title: "",
    compact: false,
    beforeLabel: "",
    afterLabel: "",
    rules: () => [],
    ruleDetails: () => [],
    movementLabels: () => ({}),
    blocklistBlocked: false,
    blocklistVersion: null,
    selectedRuleId: undefined,
  },
);

const emit = defineEmits<{
  "update:selectedRuleId": [value: string | null];
}>();

const { t, te } = useI18n();
const selectedIndex = ref(0);
const hoveredRuleId = ref<string | null>(null);
const pinnedRuleId = ref<string | null>(props.selectedRuleId ?? null);
const hoveredItemId = ref<string | null>(null);
const pinnedItemId = ref<string | null>(null);

watch(
  () => props.selectedRuleId,
  (next) => {
    if (next !== undefined) {
      pinnedRuleId.value = next;
    }
  },
);

const BLOCKLIST_RULE_ID = "__blocklist__";

watch(
  () => props.queries.length,
  (length) => {
    if (selectedIndex.value >= length) selectedIndex.value = 0;
  },
);

watch(
  () => props.queries,
  () => {
    pinnedRuleId.value = null;
    hoveredRuleId.value = null;
    pinnedItemId.value = null;
    hoveredItemId.value = null;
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

const detailById = computed(() => {
  const map = new Map<string, SerpRuleDetailView>();
  for (const detail of props.ruleDetails) map.set(detail.rule_id, detail);
  for (const rule of props.rules) {
    if (!map.has(rule.rule_id)) map.set(rule.rule_id, rule);
  }
  return map;
});

const activeRuleId = computed(() => hoveredRuleId.value ?? pinnedRuleId.value);
const activeItemId = computed(() => hoveredItemId.value ?? pinnedItemId.value);

function onWindowKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && pinnedItemId.value !== null) {
    pinnedItemId.value = null;
  }
}

onMounted(() => {
  window.addEventListener("keydown", onWindowKeydown);
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onWindowKeydown);
});

function movementTone(movement: SerpItemDiff["movement"]): StatusTone {
  if (movement === "up" || movement === "new") return "success";
  if (movement === "down") return "warning";
  if (movement === "blocked") return "danger";
  return "neutral";
}

function movementLabel(item: SerpItemDiff): string {
  const template = props.movementLabels[item.movement];
  if (template) {
    const delta =
      item.rank_delta !== null && item.rank_delta !== undefined
        ? Math.abs(item.rank_delta)
        : "";
    return template
      .replaceAll("{n}", String(delta))
      .replaceAll("{delta}", String(delta))
      .replaceAll("%n", String(delta))
      .replaceAll("%delta", String(delta));
  }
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
  const uxKey = `ux.workbench.ruleTypes.${type}`;
  if (te(uxKey)) return t(uxKey);
  const key = `rules.ruleTypes.${type}`;
  return te(key) ? t(key) : type;
}

function ruleHitLabel(hit: SerpRuleHit): string {
  const detail = detailById.value.get(hit.rule_id);
  if (detail?.label) return detail.label;
  if (hit.payload && typeof hit.payload === "object") {
    const summary = formatRulePayload(
      { type: hit.type, payload: hit.payload },
      (key, params) => t(key, params ?? {}),
    );
    if (summary && summary !== "—") return summary;
  }
  if (detail?.type_label) {
    return `${detail.type_label}${hit.match_pattern ? ` · ${hit.match_pattern}` : ""}`;
  }
  return `${ruleTypeLabel(hit.type)}${hit.match_pattern ? ` · ${hit.match_pattern}` : ""}`;
}

interface RuleChip {
  rule_id: string;
  label: string;
  type_label: string;
  summary: string;
  ruleset_label: string;
  affectedCount: number;
  isBlocklist: boolean;
}

function itemHasRule(item: SerpItemDiff, ruleId: string): boolean {
  if (ruleId === BLOCKLIST_RULE_ID) {
    const query = selected.value;
    if (!query) return false;
    return query.blocked_items.some((entry) => entry.item_id === item.item_id);
  }
  return item.matched_rules.some((hit) => hit.rule_id === ruleId);
}

function countAffected(ruleId: string): number {
  const query = selected.value;
  if (!query) return 0;
  const ids = new Set<string>();
  for (const item of [...query.items, ...query.blocked_items]) {
    if (itemHasRule(item, ruleId)) ids.add(item.item_id);
  }
  return ids.size;
}

const showBlocklistChip = computed(() => {
  const query = selected.value;
  if (!query) return false;
  if (props.blocklistBlocked || query.policy_blocked) return true;
  return query.blocked_items.some((item) =>
    item.matched_rules.some((hit) => hit.type === "block"),
  );
});

const ruleChips = computed<RuleChip[]>(() => {
  const query = selected.value;
  if (!query) return [];
  const chips: RuleChip[] = [];
  const seen = new Set<string>();
  const pushChip = (hit: {
    rule_id: string;
    type?: string;
    match_pattern?: string;
    payload?: Record<string, unknown> | null;
  }) => {
    if (!hit.rule_id || seen.has(hit.rule_id)) return;
    seen.add(hit.rule_id);
    const detail = detailById.value.get(hit.rule_id);
    const hitType = hit.type ?? detail?.type ?? "rule";
    const typeLabel = detail?.type_label || ruleTypeLabel(hitType);
    let label = detail?.label;
    const payload = hit.payload ?? detail?.payload;
    if (!label && payload && typeof payload === "object") {
      const summary = formatRulePayload(
        { type: hitType, payload },
        (key, params) => t(key, params ?? {}),
      );
      if (summary && summary !== "—") label = summary;
    }
    const finalLabel =
      label || `${typeLabel}${hit.match_pattern ? ` · ${hit.match_pattern}` : ""}`;
    chips.push({
      rule_id: hit.rule_id,
      label: finalLabel,
      type_label: typeLabel,
      summary: detail?.summary ?? "",
      ruleset_label: detail?.ruleset_label ?? "",
      affectedCount: countAffected(hit.rule_id),
      isBlocklist: false,
    });
  };

  if (props.rules.length > 0) {
    for (const rule of props.rules) {
      pushChip({
        rule_id: rule.rule_id,
        type: rule.type,
        match_pattern: rule.match_pattern,
        payload: rule.payload,
      });
    }
  } else {
    for (const hit of query.matched_rules ?? []) pushChip(hit);
    for (const item of [...query.items, ...query.blocked_items]) {
      for (const hit of item.matched_rules ?? []) pushChip(hit);
    }
  }

  if (showBlocklistChip.value) {
    const label = te("ux.workbench.ruleTags.blocklist")
      ? t("ux.workbench.ruleTags.blocklist")
      : "Blocklist";
    chips.push({
      rule_id: BLOCKLIST_RULE_ID,
      label,
      type_label: label,
      summary: props.blocklistVersion
        ? `${t("ux.workbench.serp.blocklistVersion")}: ${props.blocklistVersion}`
        : "",
      ruleset_label: props.blocklistVersion ?? "",
      affectedCount: countAffected(BLOCKLIST_RULE_ID),
      isBlocklist: true,
    });
  }
  return chips;
});

function toggleRule(ruleId: string) {
  const next = pinnedRuleId.value === ruleId ? null : ruleId;
  pinnedRuleId.value = next;
  emit("update:selectedRuleId", next);
}

function toggleItem(itemId: string) {
  pinnedItemId.value = pinnedItemId.value === itemId ? null : itemId;
}

function isRuleHighlighted(ruleId: string): boolean {
  if (!activeItemId.value) return false;
  const item = activeItem.value;
  if (!item) return false;
  return itemHasRule(item, ruleId);
}

function itemHighlighted(item: SerpItemDiff): boolean {
  return Boolean(activeRuleId.value && itemHasRule(item, activeRuleId.value));
}

function itemDimmed(item: SerpItemDiff): boolean {
  return Boolean(activeRuleId.value && !itemHasRule(item, activeRuleId.value));
}

const activeItem = computed<SerpItemDiff | null>(() => {
  const query = selected.value;
  if (!query || !activeItemId.value) return null;
  return (
    [...query.items, ...query.blocked_items].find(
      (item) => item.item_id === activeItemId.value,
    ) ?? null
  );
});

const pinnedItem = computed<SerpItemDiff | null>(() => {
  const query = selected.value;
  if (!query || !pinnedItemId.value) return null;
  return (
    [...query.items, ...query.blocked_items].find(
      (item) => item.item_id === pinnedItemId.value,
    ) ?? null
  );
});

const pinnedItemHits = computed(() => {
  const item = pinnedItem.value;
  if (!item) return [];
  return item.matched_rules.map((hit) => {
    const detail = detailById.value.get(hit.rule_id);
    return {
      hit,
      detail,
      typeLabel: detail?.type_label || ruleTypeLabel(hit.type),
      label: detail?.label || ruleHitLabel(hit),
      summary: detail?.summary ?? "",
      versionLabel:
        detail?.ruleset_label ||
        [detail?.ruleset_id, detail?.ruleset_version].filter(Boolean).join(" · "),
      matchLabel: [hit.match_mode, hit.match_pattern].filter(Boolean).join(" "),
    };
  });
});

const pinnedItemBlocklist = computed(() => {
  const item = pinnedItem.value;
  const query = selected.value;
  if (!item || !query) return false;
  if (query.blocked_items.some((entry) => entry.item_id === item.item_id)) return true;
  return Boolean(props.blocklistBlocked || query.policy_blocked) && item.movement === "blocked";
});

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

const resolvedBeforeLabel = computed(
  () => props.beforeLabel || t("serpDiff.before"),
);
const resolvedAfterLabel = computed(
  () => props.afterLabel || t("serpDiff.after"),
);
</script>

<template>
  <section
    class="diff-panel serp-diff-panel sl-card"
    :class="{ 'serp-diff-panel--compact': compact }"
    data-test="serp-diff-panel"
  >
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

      <div
        v-if="ruleChips.length > 0"
        class="serp-diff-panel__chips"
        data-test="serp-diff-rule-chips"
      >
        <button
          v-for="chip in ruleChips"
          :key="chip.rule_id"
          type="button"
          class="serp-rule-chip"
          :class="{
            'is-active': activeRuleId === chip.rule_id,
            'is-highlighted': isRuleHighlighted(chip.rule_id),
            'is-blocklist': chip.isBlocklist,
          }"
          :aria-pressed="pinnedRuleId === chip.rule_id"
          :title="[chip.type_label, chip.summary, chip.ruleset_label].filter(Boolean).join(' · ')"
          :data-test="`serp-rule-chip-${chip.rule_id}`"
          @mouseenter="hoveredRuleId = chip.rule_id"
          @mouseleave="hoveredRuleId = null"
          @focus="hoveredRuleId = chip.rule_id"
          @blur="hoveredRuleId = null"
          @click="toggleRule(chip.rule_id)"
        >
          <span class="serp-rule-chip__label">{{ chip.label }}</span>
          <span v-if="chip.affectedCount > 0" class="serp-rule-chip__count">
            {{ t("ux.workbench.serp.affectedItems", { count: chip.affectedCount }) }}
          </span>
          <span v-if="chip.ruleset_label" class="serp-rule-chip__version">
            {{ chip.ruleset_label }}
          </span>
        </button>
      </div>

      <p class="sl-field__hint serp-diff-panel__pin-hint" data-test="serp-diff-pin-hint">
        {{ t("serpDiff.clickRowToPinHint") }}
      </p>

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
          <span class="serp-diff-panel__label">{{ resolvedBeforeLabel }}</span>
          <div v-if="beforeRows.length === 0" class="serp-diff-panel__empty">
            {{ t("serpDiff.emptySide") }}
          </div>
          <div
            v-for="item in beforeRows"
            :key="`before-${item.item_id}`"
            class="serp-diff-row"
            :class="[
              `is-${item.movement}`,
              {
                'is-rule-highlight': itemHighlighted(item),
                'is-rule-dimmed': itemDimmed(item),
                'is-item-active': activeItemId === item.item_id,
              },
            ]"
            :data-highlighted="itemHighlighted(item) ? 'true' : undefined"
            :data-item-id="item.item_id"
            data-test="serp-before-item"
            role="button"
            tabindex="0"
            @mouseenter="hoveredItemId = item.item_id"
            @mouseleave="hoveredItemId = null"
            @focus="hoveredItemId = item.item_id"
            @blur="hoveredItemId = null"
            @click="toggleItem(item.item_id)"
            @keydown.enter.prevent="toggleItem(item.item_id)"
            @keydown.space.prevent
            @keyup.space="toggleItem(item.item_id)"
            @keydown.escape="pinnedItemId = null"
          >
            <span class="serp-diff-row__rank">{{ item.before_rank !== null ? `#${item.before_rank}` : "—" }}</span>
            <span class="serp-diff-row__main">
              <strong>{{ item.title }}</strong>
              <span v-if="item.before_score !== null" class="sl-field__hint">
                {{ t("serpDiff.score", { score: item.before_score.toFixed(3) }) }}
              </span>
              <span v-if="item.matched_rules.length > 0" class="serp-diff-row__rules">
                <StatusBadge
                  v-for="hit in item.matched_rules.slice(0, 4)"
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
          <span class="serp-diff-panel__label">{{ resolvedAfterLabel }}</span>
          <div v-if="afterRows.length === 0" class="serp-diff-panel__empty">
            {{ t("serpDiff.emptySide") }}
          </div>
          <div
            v-for="item in afterRows"
            :key="`after-${item.item_id}`"
            class="serp-diff-row"
            :class="[
              `is-${item.movement}`,
              {
                'is-rule-highlight': itemHighlighted(item),
                'is-rule-dimmed': itemDimmed(item),
                'is-item-active': activeItemId === item.item_id,
              },
            ]"
            :data-highlighted="itemHighlighted(item) ? 'true' : undefined"
            :data-item-id="item.item_id"
            data-test="serp-after-item"
            role="button"
            tabindex="0"
            @mouseenter="hoveredItemId = item.item_id"
            @mouseleave="hoveredItemId = null"
            @focus="hoveredItemId = item.item_id"
            @blur="hoveredItemId = null"
            @click="toggleItem(item.item_id)"
            @keydown.enter.prevent="toggleItem(item.item_id)"
            @keydown.space.prevent
            @keyup.space="toggleItem(item.item_id)"
            @keydown.escape="pinnedItemId = null"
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
                  v-for="hit in item.matched_rules.slice(0, 4)"
                  :key="`${item.item_id}-${hit.scope}-${hit.rule_id}`"
                  :label="ruleHitLabel(hit)"
                  :title="hit.rule_id"
                  tone="info"
                />
              </span>
              <span
                v-if="item.sub_scores && Object.keys(item.sub_scores).length > 0"
                class="serp-diff-row__rules"
                data-test="serp-item-sub-scores"
              >
                <StatusBadge
                  v-for="(val, key) in item.sub_scores"
                  :key="`${item.item_id}-sub-${key}`"
                  :label="`${String(key)}: ${Number(val).toFixed(3)}`"
                  :title="t('rankingModels.sandbox.subScoresLabel')"
                  tone="neutral"
                />
              </span>
              <span
                v-if="props.blocklistBlocked && item.movement === 'blocked'"
                class="serp-diff-row__rules"
              >
                <StatusBadge
                  :label="te('ux.workbench.ruleTags.blocklist') ? t('ux.workbench.ruleTags.blocklist') : 'Blocklist'"
                  tone="danger"
                />
              </span>
            </span>
            <StatusBadge :label="movementLabel(item)" :tone="movementTone(item.movement)" />
          </div>
        </div>
      </div>

      <div
        v-if="pinnedItem"
        class="serp-item-detail sl-surface-muted"
        :data-item-id="pinnedItem.item_id"
        data-test="serp-item-rule-detail"
      >
        <header class="serp-item-detail__head">
          <div class="serp-item-detail__head-main">
            <strong>{{ pinnedItem.title }}</strong>
            <StatusBadge
              :label="movementLabel(pinnedItem)"
              :tone="movementTone(pinnedItem.movement)"
            />
            <span class="sl-field__hint">
              {{ t("ux.workbench.serp.itemRanks", {
                before: pinnedItem.before_rank !== null ? `#${pinnedItem.before_rank}` : "—",
                after: pinnedItem.after_rank !== null ? `#${pinnedItem.after_rank}` : "—",
              }) }}
            </span>
            <span v-if="pinnedItem.after_score !== null" class="sl-field__hint">
              {{ t("serpDiff.score", { score: pinnedItem.after_score.toFixed(3) }) }}
              <template v-if="pinnedItem.score_delta !== null">
                · {{ t("serpDiff.delta", { delta: scoreDelta(pinnedItem) }) }}
              </template>
            </span>
          </div>
          <button
            type="button"
            class="serp-item-detail__close"
            data-test="serp-item-detail-close"
            @click="pinnedItemId = null"
          >
            {{ t("serpDiff.unpinItem") }}
          </button>
        </header>
        <ul v-if="pinnedItemHits.length > 0" class="serp-item-detail__rules">
          <li
            v-for="entry in pinnedItemHits"
            :key="`${pinnedItem.item_id}-${entry.hit.scope}-${entry.hit.rule_id}`"
            class="serp-item-detail__rule"
            :data-test="`serp-item-hit-${entry.hit.rule_id}`"
          >
            <StatusBadge :label="entry.typeLabel" tone="info" />
            <span class="serp-item-detail__label">{{ entry.label }}</span>
            <span v-if="entry.summary" class="serp-item-detail__summary">{{ entry.summary }}</span>
            <span class="sl-field__hint">{{ entry.matchLabel }}</span>
            <span v-if="entry.hit.priority !== undefined" class="sl-field__hint">
              {{ t("ux.workbench.serp.priority", { priority: entry.hit.priority }) }}
            </span>
            <span v-if="entry.versionLabel" class="sl-field__hint">{{ entry.versionLabel }}</span>
            <span class="sl-field__hint">{{ entry.hit.rule_id }}</span>
          </li>
        </ul>
        <p v-else class="sl-field__hint">{{ t("ux.workbench.serp.noItemRules") }}</p>
        <p v-if="pinnedItemBlocklist" class="serp-item-detail__blocklist">
          {{ t("ux.workbench.serp.blocklistIntercepted") }}
          <template v-if="props.blocklistVersion"> · {{ props.blocklistVersion }}</template>
        </p>
      </div>

      <div v-if="selected.blocked_items.length > 0" class="serp-diff-panel__blocked" data-test="serp-diff-blocked">
        <span class="serp-diff-panel__label">{{ t("serpDiff.blockedTitle") }}</span>
        <div
          v-for="item in selected.blocked_items"
          :key="`blocked-${item.item_id}`"
          class="serp-diff-row is-blocked"
          :class="{
            'is-rule-highlight': itemHighlighted(item),
            'is-rule-dimmed': itemDimmed(item),
            'is-item-active': activeItemId === item.item_id,
          }"
          :data-highlighted="itemHighlighted(item) ? 'true' : undefined"
          :data-item-id="item.item_id"
          data-test="serp-blocked-item"
          role="button"
          tabindex="0"
          @mouseenter="hoveredItemId = item.item_id"
          @mouseleave="hoveredItemId = null"
          @focus="hoveredItemId = item.item_id"
          @blur="hoveredItemId = null"
          @click="toggleItem(item.item_id)"
          @keydown.enter.prevent="toggleItem(item.item_id)"
          @keydown.space.prevent
          @keyup.space="toggleItem(item.item_id)"
        >
          <span class="serp-diff-row__rank">{{ item.before_rank !== null ? `#${item.before_rank}` : "—" }}</span>
          <span class="serp-diff-row__main">
            <strong>{{ item.title }}</strong>
            <span v-if="item.matched_rules.length > 0" class="serp-diff-row__rules">
              <StatusBadge
                v-for="hit in item.matched_rules.slice(0, 4)"
                :key="`${item.item_id}-${hit.scope}-${hit.rule_id}`"
                :label="ruleHitLabel(hit)"
                :title="hit.rule_id"
                tone="info"
              />
            </span>
            <span
              v-if="props.blocklistBlocked || selected.policy_blocked"
              class="serp-diff-row__rules"
            >
              <StatusBadge
                :label="te('ux.workbench.ruleTags.blocklist') ? t('ux.workbench.ruleTags.blocklist') : 'Blocklist'"
                tone="danger"
              />
            </span>
          </span>
          <StatusBadge :label="movementLabel(item)" :tone="movementTone(item.movement)" />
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

.serp-diff-panel__chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.serp-rule-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-full);
  background: var(--surface);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: border-color var(--motion), background var(--motion), color var(--motion);
}

.serp-rule-chip:hover,
.serp-rule-chip.is-active,
.serp-rule-chip.is-highlighted {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-on-tint);
}

.serp-rule-chip.is-blocklist {
  border-color: color-mix(in srgb, var(--danger) 35%, var(--line));
}

.serp-rule-chip.is-blocklist:hover,
.serp-rule-chip.is-blocklist.is-active,
.serp-rule-chip.is-blocklist.is-highlighted {
  background: var(--danger-soft);
  color: var(--danger);
  border-color: var(--danger);
}

.serp-rule-chip__label {
  font-weight: 600;
}

.serp-rule-chip__count,
.serp-rule-chip__version {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--text-faint);
}

.serp-diff-panel__pin-hint {
  margin: 0;
  font-size: 12px;
}

.serp-item-detail {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12.5px;
}

.serp-item-detail__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.serp-item-detail__head-main {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.serp-item-detail__close {
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text-secondary);
  padding: 2px 8px;
  font-size: 12px;
  cursor: pointer;
}

.serp-item-detail__close:hover {
  border-color: var(--line-strong);
  color: var(--text);
}

.serp-item-detail__rules {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.serp-item-detail__rule {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 6px 8px;
  border-radius: var(--radius-sm);
  background: var(--surface);
  border: 1px solid var(--line);
}

.serp-item-detail__label {
  font-weight: 600;
  color: var(--text);
}

.serp-item-detail__summary {
  color: var(--text-secondary);
}

.serp-item-detail__blocklist {
  margin: 0;
  color: var(--danger);
  font-size: 12px;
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
  cursor: pointer;
  transition: background var(--motion), opacity var(--motion), box-shadow var(--motion);
}

.serp-diff-row:last-child {
  border-bottom: none;
}

.serp-diff-row:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px var(--focus);
}

.serp-diff-row.is-blocked {
  opacity: 0.78;
  text-decoration: line-through;
}

.serp-diff-row.is-rule-highlight,
.serp-diff-row.is-item-active {
  background: var(--accent-soft);
  box-shadow: inset 3px 0 0 var(--accent);
}

.serp-diff-row.is-rule-dimmed {
  opacity: 0.5;
}

.serp-diff-row.is-blocked.is-rule-highlight,
.serp-diff-row.is-blocked.is-item-active {
  background: var(--danger-soft);
  box-shadow: inset 3px 0 0 var(--danger);
  opacity: 1;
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
