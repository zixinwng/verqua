<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElInput,
  ElOption,
  ElRadioButton,
  ElRadioGroup,
  ElSelect,
  ElTag,
} from "element-plus";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  personalizationApi,
  type PersonalizationCompareColumn,
  type PersonalizationCompareResult,
} from "../../api/client";
import EmptyState from "../../ui-kit/EmptyState.vue";

const props = defineProps<{
  modelValue: boolean;
  projectId?: string;
  query?: string;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
}>();

const { t } = useI18n();

interface PersonaDraft {
  localId: string;
  label: string;
  payload: Record<string, unknown>;
}

const compareMode = ref<"personas" | "strategy" | "models">("personas");
const externalSlug = ref("");
const queryInput = ref(props.query ?? "");
const selectedPreset = ref("asics");
const customBrand = ref("");
const hashInput = ref("");
const personas = ref<PersonaDraft[]>([]);
const running = ref(false);
const result = ref<PersonalizationCompareResult | null>(null);

let nextLocalId = 1;

watch(
  () => props.modelValue,
  (open) => {
    if (open && !queryInput.value && props.query) queryInput.value = props.query;
    if (open && personas.value.length === 0) {
      addPresetPersona("asics");
    }
  },
);

function makeBrandProfile(brand: string, weight = 1) {
  return {
    source: "request_inline",
    preferred_brands: brand ? [{ key: brand, weight }] : [],
    preferred_categories: [],
    tags: [],
  };
}

function presetEntry(key: string): { label: string; payload: Record<string, unknown> } {
  if (key === "nike") {
    return {
      label: t("personalization.sandbox.presetNikeRunner"),
      payload: {
        name: t("personalization.sandbox.presetNikeRunner"),
        cohort: "active",
        profile: makeBrandProfile("Nike", 1),
      },
    };
  }
  if (key === "budget") {
    return {
      label: t("personalization.sandbox.presetPriceSensitive"),
      payload: {
        name: t("personalization.sandbox.presetPriceSensitive"),
        cohort: "active",
        profile: {
          source: "request_inline",
          preferred_brands: [],
          preferred_categories: [{ key: "running_shoes", weight: 0.4 }],
          price_band: { min: 100, max: 300, median: 200 },
          tags: [],
        },
      },
    };
  }
  return {
    label: t("personalization.sandbox.presetAsicsRunner"),
    payload: {
      name: t("personalization.sandbox.presetAsicsRunner"),
      cohort: "active",
      profile: {
        source: "request_inline",
        preferred_brands: [{ key: "Asics", weight: 1 }],
        preferred_categories: [{ key: "running_shoes", weight: 0.8 }],
        tags: [],
      },
    },
  };
}

function pushPersona(entry: { label: string; payload: Record<string, unknown> }) {
  if (personas.value.length >= 4) return;
  personas.value.push({
    localId: `pd_${nextLocalId++}`,
    label: entry.label,
    payload: { ...entry.payload, name: entry.label },
  });
}

function addPresetPersona(key = selectedPreset.value) {
  pushPersona(presetEntry(key));
}

function addCustomBrandPersona() {
  const brand = customBrand.value.trim();
  if (!brand) return;
  pushPersona({
    label: brand,
    payload: { name: brand, cohort: "active", profile: makeBrandProfile(brand, 1) },
  });
  customBrand.value = "";
}

function addHashPersona() {
  const hash = hashInput.value.trim();
  if (!hash) return;
  pushPersona({
    label: `hash:${hash.slice(0, 10)}`,
    payload: { user_id_hash: hash },
  });
  hashInput.value = "";
}

function removePersona(localId: string) {
  personas.value = personas.value.filter((entry) => entry.localId !== localId);
}

function movementFor(col: PersonalizationCompareColumn, itemId: string) {
  const trace = col.personalization_items.find((entry) => entry.item_id === itemId);
  if (!trace) return { label: "", delta: 0, reasons: [] as string[], floorBlocked: false };
  const delta = trace.rank_delta;
  const label = delta > 0 ? `↑${delta}` : delta < 0 ? `↓${Math.abs(delta)}` : "0";
  return {
    label,
    delta,
    reasons: trace.personalization_reasons ?? [],
    floorBlocked: Boolean(trace.floor_blocked),
  };
}

async function runCompare() {
  if (!queryInput.value.trim()) return;
  if (compareMode.value === "personas" && personas.value.length === 0) return;
  if (compareMode.value === "models" && !externalSlug.value.trim()) return;
  running.value = true;
  try {
    const firstPayload = (personas.value[0]?.payload ?? presetEntry("asics").payload) as Record<string, unknown>;
    const body: Parameters<typeof personalizationApi.personalizationCompare>[0] = {
      project_id: props.projectId || undefined,
      query: queryInput.value.trim(),
      mode: compareMode.value,
      top_k: 10,
      personalization: {
        personalization_mode: "builtin_lightweight",
        blend_weight: 0.65,
        exact_intent_guard: false,
      },
      ...(compareMode.value === "models" ? { external_endpoint_slug: externalSlug.value.trim() } : {}),
      ...(compareMode.value === "personas"
        ? { personas: personas.value.map((entry) => entry.payload) }
        : {
            user_context: firstPayload.profile
              ? {
                  cohort: firstPayload.cohort ?? "active",
                  profile: firstPayload.profile,
                }
              : firstPayload,
          }),
    };
    result.value = await personalizationApi.personalizationCompare(body);
  } catch {
    result.value = { mode: compareMode.value, query: queryInput.value, baseline_key: "", columns: [] };
  } finally {
    running.value = false;
  }
}

const columns = computed(() => result.value?.columns ?? []);
const displayQuery = computed(() => queryInput.value || props.query || "");
</script>

<template>
  <ElDialog
    :model-value="props.modelValue"
    :title="t('personalization.sandbox.dialogTitle')"
    width="min(1180px, 92vw)"
    class="persona-compare-dialog"
    data-test="persona-compare-dialog"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="pcd-body">
      <div class="pcd-controls">
        <div class="pcd-row">
          <span class="pcd-label">{{ t('personalization.sandbox.queryLabel') }}</span>
          <ElInput
            v-model="queryInput"
            :placeholder="t('personalization.sandbox.queryPlaceholder')"
            class="pcd-query-input"
            data-test="compare-query-input"
            @keyup.enter="runCompare"
          />
          <ElRadioGroup v-model="compareMode" data-test="compare-mode-radio">
            <ElRadioButton value="personas">{{ t("personalization.sandbox.modePersonas") }}</ElRadioButton>
            <ElRadioButton value="strategy">{{ t("personalization.sandbox.modeStrategy") }}</ElRadioButton>
            <ElRadioButton value="models">{{ t("personalization.sandbox.modeModels") }}</ElRadioButton>
          </ElRadioGroup>
        </div>

        <div v-if="compareMode === 'models'" class="pcd-row" data-test="compare-models-options">
          <span class="pcd-label">{{ t('personalization.sandbox.externalSlugLabel') }}</span>
          <ElInput
            v-model="externalSlug"
            :placeholder="t('personalization.sandbox.externalSlugPlaceholder')"
            class="pcd-hash-input"
            data-test="compare-external-slug-input"
          />
        </div>

        <div class="pcd-row pcd-row--wrap">
          <ElSelect
            v-model="selectedPreset"
            :placeholder="t('personalization.sandbox.presetLabel')"
            class="pcd-preset-select"
            data-test="persona-preset-select"
          >
            <ElOption :label="t('personalization.sandbox.presetAsicsRunner')" value="asics" />
            <ElOption :label="t('personalization.sandbox.presetNikeRunner')" value="nike" />
            <ElOption :label="t('personalization.sandbox.presetPriceSensitive')" value="budget" />
          </ElSelect>
          <ElButton :disabled="personas.length >= 4" data-test="add-preset-persona" @click="addPresetPersona()">
            {{ t("personalization.sandbox.addPresetPersona") }}
          </ElButton>
          <ElInput
            v-model="customBrand"
            :placeholder="t('personalization.sandbox.customBrandPlaceholder')"
            class="pcd-small-input"
            data-test="custom-brand-input"
            @keyup.enter="addCustomBrandPersona"
          />
          <ElButton :disabled="personas.length >= 4 || !customBrand.trim()" data-test="add-brand-persona" @click="addCustomBrandPersona">
            {{ t("personalization.sandbox.addBrandPersona") }}
          </ElButton>
        </div>

        <div class="pcd-row">
          <ElInput
            v-model="hashInput"
            :placeholder="t('personalization.sandbox.hashPlaceholder')"
            class="pcd-hash-input"
            data-test="hash-replay-input"
            @keyup.enter="addHashPersona"
          />
          <ElButton :disabled="personas.length >= 4 || !hashInput.trim()" data-test="add-hash-persona" @click="addHashPersona">
            {{ t("personalization.sandbox.addHashPersona") }}
          </ElButton>
          <ElButton
            type="primary"
            :loading="running"
            :disabled="compareMode === 'models' && !externalSlug.trim()"
            class="pcd-run-btn"
            data-test="run-persona-compare"
            @click="runCompare"
          >
            {{ t("personalization.sandbox.runBtn") }}
          </ElButton>
        </div>

        <div v-if="personas.length > 0" class="pcd-tags" data-test="selected-personas">
          <ElTag
            v-for="entry in personas"
            :key="entry.localId"
            closable
            class="pcd-persona-tag"
            :data-test="`persona-chip-${entry.localId}`"
            @close="removePersona(entry.localId)"
          >
            {{ entry.label }}
          </ElTag>
        </div>
      </div>

      <EmptyState
        v-if="columns.length === 0"
        :title="t('personalization.sandbox.emptyHint')"
        test-id="persona-compare-empty"
      />

      <div v-else class="pcd-grid" data-test="persona-compare-grid">
        <div
          v-for="col in columns"
          :key="col.key"
          class="pcd-column"
          :data-test="`compare-column-${col.key}`"
        >
          <div class="pcd-column__head">
            <strong>{{ col.label || col.key }}</strong>
            <ElTag v-if="col.profile_status" size="small" effect="plain">{{ col.profile_status }}</ElTag>
          </div>
          <p class="pcd-column__sub">{{ displayQuery }}</p>
          <ol class="pcd-items">
            <li
              v-for="item in col.items"
              :key="item.item_id"
              class="pcd-item"
              :data-test="`compare-item-${col.key}-${item.item_id}`"
            >
              <div class="pcd-item__top">
                <span class="pcd-item__rank">#{{ item.rank }}</span>
                <span class="pcd-item__title">{{ item.title || item.item_id }}</span>
              </div>
              <template v-if="movementFor(col, item.item_id).delta !== 0 || movementFor(col, item.item_id).reasons.length > 0 || movementFor(col, item.item_id).floorBlocked">
                <div class="pcd-item__meta">
                  <span
                    v-if="movementFor(col, item.item_id).label"
                    class="pcd-delta"
                    :class="movementFor(col, item.item_id).delta > 0 ? 'is-up' : movementFor(col, item.item_id).delta < 0 ? 'is-down' : ''"
                    :data-test="`rank-delta-${col.key}-${item.item_id}`"
                  >
                    {{ movementFor(col, item.item_id).label }}
                  </span>
                  <ElTag
                    v-if="movementFor(col, item.item_id).floorBlocked"
                    type="warning"
                    size="small"
                    :data-test="`floor-blocked-${col.key}-${item.item_id}`"
                  >
                    {{ t("personalization.sandbox.floorBlockedTag") }}
                  </ElTag>
                </div>
                <div class="pcd-reasons">
                  <span
                    v-for="reason in movementFor(col, item.item_id).reasons.slice(0, 3)"
                    :key="reason"
                    class="pcd-reason-chip"
                  >
                    {{ reason }}
                  </span>
                </div>
              </template>
            </li>
          </ol>
        </div>
      </div>
    </div>
    <template #footer>
      <ElButton data-test="persona-compare-close" @click="emit('update:modelValue', false)">
        {{ t("personalization.cancel") }}
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.pcd-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.pcd-controls {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--line);
}

.pcd-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.pcd-row--wrap {
  flex-wrap: wrap;
}

.pcd-label {
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
}

.pcd-query-input {
  max-width: 280px;
}

.pcd-preset-select {
  width: 260px;
}

.pcd-small-input {
  width: 200px;
}

.pcd-hash-input {
  width: 260px;
}

.pcd-run-btn {
  margin-left: auto;
}

.pcd-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.pcd-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
  gap: 12px;
}

.pcd-column {
  border: 1px solid var(--line);
  border-radius: var(--radius-sm, 6px);
  padding: 10px;
  background: var(--surface);
}

.pcd-column__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}

.pcd-column__sub {
  margin: 4px 0 8px;
  font-size: 12px;
  color: var(--text-muted);
}

.pcd-items {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.pcd-item {
  border-top: 1px solid var(--line-tertiary);
  padding-top: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.pcd-item__top {
  display: flex;
  gap: 6px;
  align-items: baseline;
}

.pcd-item__rank {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-muted);
}

.pcd-item__title {
  font-size: 13px;
  font-weight: 500;
}

.pcd-item__meta {
  display: flex;
  align-items: center;
  gap: 8px;
}

.pcd-delta {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.pcd-delta.is-up {
  color: var(--accent);
}

.pcd-delta.is-down {
  color: var(--danger);
}

.pcd-reasons {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.pcd-reason-chip {
  font-size: 11px;
  background: var(--surface-muted);
  color: var(--text-secondary);
  border-radius: 4px;
  padding: 1px 6px;
}
</style>
