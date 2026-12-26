<script setup lang="ts">
import { ElButton, ElDialog, ElTooltip, ElSelect, ElOption } from "element-plus";;
import { computed, reactive, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useProjectStore } from "../../stores/project";

interface StoredRule {
  index: number;
  type: string;
  match: { mode: string; pattern: string };
  priority: number;
  payload: Record<string, unknown>;
  confidence: number;
  needs_review: boolean;
  reason: string;
  source_case_id: string | null;
}

interface TuneDraft {
  index: number;
  type: string;
  enabled: boolean;
  priority: number;
  mode: string;
  pattern: string;
  targetQuery: string;
  direction: string;
  terms: string;
  minResults: string;
  strategy: string;
  fallbackQuery: string;
  itemIds: string;
  scope: string;
  values: string;
  attrKey: string;
  weight: string;
  scoreMode: string;
  pins: string;
}

export interface TuneRulePayload {
  index: number;
  enabled: boolean;
  priority: number;
  match: { mode: string; pattern: string };
  payload: Record<string, unknown>;
}

const props = defineProps<{
  visible: boolean;
  rules: StoredRule[];
  saving?: boolean;
  error?: string;
}>();

const emit = defineEmits<{
  (event: "update:visible", value: boolean): void;
  (event: "save", rules: TuneRulePayload[]): void;
}>();

const { t } = useI18n();
const projectStore = useProjectStore();
const autopilotAiEnabled = computed(() => projectStore.isAiCapabilityEnabled("autopilot"));
const autopilotDisabledTip = computed(() =>
  !projectStore.activeProjectAiCapabilities.enabled
    ? t("aiCapability.disabledMasterNotice")
    : t("aiCapability.disabledNotice", { capability: t("admin.projects.form.aiAutopilot") }),
);
const drafts = reactive<TuneDraft[]>([]);

function csv(value: unknown): string {
  return Array.isArray(value)
    ? value.filter((entry) => typeof entry === "string").join(", ")
    : "";
}

function draftFromRule(rule: StoredRule): TuneDraft {
  const payload = rule.payload ?? {};
  const pins = Array.isArray(payload.pins)
    ? payload.pins
        .map((entry) => {
          if (!entry || typeof entry !== "object") return "";
          const record = entry as Record<string, unknown>;
          return `${String(record.item_id ?? "")}:${String(record.position ?? "")}`;
        })
        .filter(Boolean)
        .join("\n")
    : "";
  return {
    index: rule.index,
    type: rule.type,
    enabled: true,
    priority: Number(rule.priority ?? 100),
    mode: rule.match?.mode ?? "contains",
    pattern: rule.match?.pattern ?? "",
    targetQuery: typeof payload.target_query === "string" ? payload.target_query : "",
    direction: payload.direction === "one_way" ? "one_way" : "two_way",
    terms: csv(payload.terms),
    minResults: String(payload.min_results ?? 3),
    strategy: payload.strategy === "inject_items" ? "inject_items" : "fallback_query",
    fallbackQuery:
      typeof payload.fallback_query === "string" ? payload.fallback_query : "",
    itemIds: csv(payload.item_ids),
    scope: typeof payload.scope === "string" ? payload.scope : "items",
    values: csv(payload.values),
    attrKey: typeof payload.attr_key === "string" ? payload.attr_key : "",
    weight: String(payload.weight ?? payload.multiplier ?? payload.add ?? 1.5),
    scoreMode: typeof payload.mode === "string" ? payload.mode : "multiply",
    pins,
  };
}

watch(
  () => [props.visible, props.rules] as const,
  ([visible]) => {
    if (!visible) return;
    drafts.splice(0, drafts.length, ...(props.rules ?? []).map(draftFromRule));
  },
  { immediate: true, deep: true },
);

function splitCsv(raw: string): string[] {
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function buildPayload(draft: TuneDraft): Record<string, unknown> {
  switch (draft.type) {
    case "rewrite":
      return { target_query: draft.targetQuery.trim() };
    case "synonym":
      return { direction: draft.direction, terms: splitCsv(draft.terms) };
    case "fallback": {
      if (draft.strategy === "inject_items") {
        return {
          min_results: Number(draft.minResults) || 0,
          strategy: "inject_items",
          item_ids: splitCsv(draft.itemIds),
        };
      }
      return {
        min_results: Number(draft.minResults) || 0,
        strategy: "fallback_query",
        fallback_query: draft.fallbackQuery.trim(),
      };
    }
    case "pin": {
      const pins = draft.pins
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const [itemId, position] = line.split(":");
          return { item_id: (itemId ?? "").trim(), position: Number(position) };
        });
      return { pins };
    }
    case "boost":
    case "bury":
      return {
        scope: draft.scope,
        values: splitCsv(draft.values),
        ...(draft.attrKey.trim() ? { attr_key: draft.attrKey.trim() } : {}),
        mode: draft.scoreMode,
        weight: Number(draft.weight) || 0,
      };
    case "block":
    default:
      return {
        scope: draft.scope,
        values: splitCsv(draft.values),
        ...(draft.attrKey.trim() ? { attr_key: draft.attrKey.trim() } : {}),
      };
  }
}

function save() {
  if (!autopilotAiEnabled.value) return;
  const payload: TuneRulePayload[] = drafts.map((draft) => ({
    index: draft.index,
    enabled: draft.enabled,
    priority: Number(draft.priority),
    match: {
      mode: draft.mode,
      pattern: draft.mode === "any" ? "" : draft.pattern.trim(),
    },
    payload: buildPayload(draft),
  }));
  emit("save", payload);
}

function ruleTypeLabel(type: string): string {
  const key = `rules.ruleTypes.${type}`;
  const translated = t(key);
  return translated === key ? type : translated;
}
</script>

<template>
  <ElDialog
    :model-value="visible"
    :title="t('overview.autopilot.tune.title')"
    width="720px"
    :close-on-click-modal="false"
    @update:model-value="emit('update:visible', $event)"
  >
    <div class="sl-stack" data-test="autopilot-tune-dialog">
      <p class="sl-card__description">{{ t("overview.autopilot.tune.hint") }}</p>
      <div v-for="draft in drafts" :key="draft.index" class="sl-surface-muted sl-stack tune-rule">
        <div class="sl-inline sl-wrap">
          <label class="sl-inline">
            <input
              v-model="draft.enabled"
              type="checkbox"
              :data-test="`autopilot-tune-enabled-${draft.index}`"
            />
            <strong>{{ ruleTypeLabel(draft.type) }}</strong>
          </label>
          <label class="sl-field tune-field">
            <span class="sl-field__label">{{ t("overview.autopilot.tune.priority") }}</span>
            <input
              v-model.number="draft.priority"
              class="sl-input"
              type="number"
              :data-test="`autopilot-tune-priority-${draft.index}`"
            />
          </label>
          <label class="sl-field tune-field">
            <span class="sl-field__label">{{ t("overview.autopilot.tune.matchMode") }}</span>
            <ElSelect
              v-model="draft.mode"
              :data-test="`autopilot-tune-mode-${draft.index}`"
              :placeholder="t('overview.autopilot.tune.matchMode')"
            >
              <ElOption v-for="mode in ['exact', 'contains', 'regex', 'any']" :key="mode" :value="mode" :label="mode" />
            </ElSelect>
          </label>
          <label class="sl-field tune-field tune-field--wide">
            <span class="sl-field__label">{{ t("overview.autopilot.tune.pattern") }}</span>
            <input
              v-model="draft.pattern"
              class="sl-input"
              :disabled="draft.mode === 'any'"
              :data-test="`autopilot-tune-pattern-${draft.index}`"
            />
          </label>
        </div>

        <div v-if="draft.type === 'rewrite'" class="sl-form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("autopilotRules.targetQuery") }}</span>
            <input v-model="draft.targetQuery" class="sl-input" :data-test="`autopilot-tune-target-${draft.index}`" />
          </label>
        </div>
        <div v-else-if="draft.type === 'synonym'" class="sl-form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("autopilotRules.terms") }}</span>
            <input v-model="draft.terms" class="sl-input" :data-test="`autopilot-tune-terms-${draft.index}`" />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("autopilotRules.direction") }}</span>
            <ElSelect
              v-model="draft.direction"
              :placeholder="t('autopilotRules.direction')"
            >
              <ElOption value="two_way" :label="t('rules.rulesets.directionTwoWay')" />
              <ElOption value="one_way" :label="t('rules.rulesets.directionOneWay')" />
            </ElSelect>
          </label>
        </div>
        <div v-else-if="draft.type === 'fallback'" class="sl-form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("autopilotRules.minResults") }}</span>
            <input v-model="draft.minResults" class="sl-input" type="number" min="0" />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("autopilotRules.strategy") }}</span>
            <ElSelect
              v-model="draft.strategy"
              :placeholder="t('autopilotRules.strategy')"
            >
              <ElOption value="fallback_query" label="fallback_query" />
              <ElOption value="inject_items" label="inject_items" />
            </ElSelect>
          </label>
          <label v-if="draft.strategy === 'fallback_query'" class="sl-field">
            <span class="sl-field__label">{{ t("autopilotRules.fallbackQuery") }}</span>
            <input v-model="draft.fallbackQuery" class="sl-input" />
          </label>
          <label v-else class="sl-field">
            <span class="sl-field__label">{{ t("autopilotRules.itemIds") }}</span>
            <input v-model="draft.itemIds" class="sl-input" />
          </label>
        </div>
        <div v-else-if="draft.type === 'pin'" class="sl-form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("autopilotRules.pins") }}</span>
            <textarea v-model="draft.pins" class="sl-textarea" rows="3" />
          </label>
        </div>
        <div v-else class="sl-form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("autopilotRules.scope") }}</span>
            <ElSelect
              v-model="draft.scope"
              :placeholder="t('autopilotRules.scope')"
            >
              <ElOption v-for="scope in ['items', 'categories', 'brands', 'shops', 'attr']" :key="scope" :value="scope" :label="t(`rules.rulesets.scopes.${scope}`)" />
            </ElSelect>
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("autopilotRules.values") }}</span>
            <input v-model="draft.values" class="sl-input" :data-test="`autopilot-tune-values-${draft.index}`" />
          </label>
          <label v-if="draft.scope === 'attr'" class="sl-field">
            <span class="sl-field__label">{{ t("autopilotRules.attrKey") }}</span>
            <input v-model="draft.attrKey" class="sl-input" />
          </label>
          <template v-if="draft.type === 'boost' || draft.type === 'bury'">
            <label class="sl-field">
              <span class="sl-field__label">{{ t("autopilotRules.scoreMode") }}</span>
              <ElSelect
                v-model="draft.scoreMode"
                :placeholder="t('autopilotRules.scoreMode')"
              >
                <ElOption value="multiply" label="multiply" />
                <ElOption v-if="draft.type === 'boost'" value="add" label="add" />
                <ElOption v-else value="demote_to_bottom" label="demote_to_bottom" />
              </ElSelect>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("autopilotRules.weight") }}</span>
              <input v-model="draft.weight" class="sl-input" type="number" step="0.1" />
            </label>
          </template>
        </div>
      </div>
      <p v-if="error" class="sl-form-error" role="alert" data-test="autopilot-tune-error">{{ error }}</p>
    </div>
    <template #footer>
      <ElButton @click="emit('update:visible', false)">{{ t("common.cancel") }}</ElButton>
      <ElTooltip
        :content="autopilotDisabledTip"
        :disabled="autopilotAiEnabled"
        placement="top"
      >
        <span>
          <ElButton
            type="primary"
            :loading="saving"
            :disabled="!autopilotAiEnabled"
            data-test="autopilot-tune-save"
            @click="save"
          >
            {{ saving ? t("overview.autopilot.tune.saving") : t("overview.autopilot.tune.save") }}
          </ElButton>
        </span>
      </ElTooltip>
    </template>
  </ElDialog>
</template>

<style scoped>
.tune-field {
  min-width: 130px;
  flex: 0 1 150px;
}

.tune-field--wide {
  flex: 1 1 220px;
}

.tune-rule {
  gap: 10px;
}
</style>
