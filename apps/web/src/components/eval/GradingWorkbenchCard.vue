<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ElButton, ElInput, ElTag } from "element-plus";
import type { EvalProductSnapshot, SymptomTagsConfig } from "../../api/client";

const props = withDefaults(
  defineProps<{
    queryText: string;
    product: EvalProductSnapshot;
    gradingLevels: number;
    rank?: number | null;
    symptomTagsConfig?: SymptomTagsConfig | null;
    requireReason?: boolean;
    submitting?: boolean;
    submitLabel?: string;
    showSkip?: boolean;
    keyboardEnabled?: boolean;
  }>(),
  {
    rank: null,
    symptomTagsConfig: null,
    requireReason: false,
    submitting: false,
    submitLabel: "",
    showSkip: false,
    keyboardEnabled: true,
  },
);

const emit = defineEmits<{
  (e: "submit", payload: { grade: number; reason: string; symptom_tags: string[] }): void;
  (e: "skip"): void;
}>();

const { t } = useI18n();

const selectedGrade = ref<number | null>(null);
const selectedTags = ref<string[]>([]);
const reason = ref("");
const validationError = ref("");

watch(
  () => `${props.queryText}::${props.product.item_id}`,
  () => {
    selectedGrade.value = null;
    selectedTags.value = [];
    reason.value = "";
    validationError.value = "";
  },
);

const gradeOptions = computed(() => {
  const levels = Math.max(2, Math.min(5, props.gradingLevels || 4));
  return Array.from({ length: levels }, (_, value) => ({
    value,
    label: t(`eval.workbench.gradeLabels.g${value}`),
  }));
});

const availableSymptomTags = computed(() => {
  if (!props.symptomTagsConfig?.enabled) return [];
  return props.symptomTagsConfig.tags ?? [];
});

const symptomRequired = computed(() => {
  if (selectedGrade.value === null) return false;
  if (!props.symptomTagsConfig?.enabled) return false;
  if (availableSymptomTags.value.length === 0) return false;
  return selectedGrade.value < props.symptomTagsConfig.require_below_grade;
});

const attrEntries = computed(() => {
  const attrs = props.product.attrs;
  if (!attrs || typeof attrs !== "object") return [];
  return Object.entries(attrs)
    .filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== "")
    .slice(0, 8);
});

function toggleTag(key: string) {
  validationError.value = "";
  if (selectedTags.value.includes(key)) {
    selectedTags.value = selectedTags.value.filter((item) => item !== key);
  } else {
    selectedTags.value = [...selectedTags.value, key];
  }
}

function selectGrade(grade: number) {
  selectedGrade.value = grade;
  validationError.value = "";
}

function handleSubmit() {
  if (selectedGrade.value === null || props.submitting) return;
  if (symptomRequired.value && selectedTags.value.length === 0) {
    validationError.value = t("eval.workbench.symptomRequired", {
      grade: props.symptomTagsConfig?.require_below_grade ?? 2,
    });
    return;
  }
  if (props.requireReason && !reason.value.trim()) {
    validationError.value = t("eval.workbench.reasonRequired");
    return;
  }
  validationError.value = "";
  emit("submit", {
    grade: selectedGrade.value,
    reason: reason.value.trim(),
    symptom_tags: [...selectedTags.value],
  });
}

function onKeydown(event: KeyboardEvent) {
  if (!props.keyboardEnabled || props.submitting) return;
  const target = event.target as HTMLElement | null;
  const tagName = target?.tagName?.toLowerCase();
  const isInput = tagName === "input" || tagName === "textarea" || target?.isContentEditable;
  if (event.key === "Enter" && !event.shiftKey && !isInput && selectedGrade.value !== null) {
    event.preventDefault();
    handleSubmit();
    return;
  }
  if (isInput || event.metaKey || event.ctrlKey || event.altKey) return;
  if (/^[0-4]$/.test(event.key)) {
    const num = Number(event.key);
    if (num < Math.max(2, Math.min(5, props.gradingLevels || 4))) {
      event.preventDefault();
      selectGrade(num);
    }
  }
}

onMounted(() => {
  window.addEventListener("keydown", onKeydown);
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown);
});
</script>

<template>
  <div class="gwc-grid" data-test="grading-workbench-card">
    <div class="gwc-pane gwc-pane--context">
      <div class="gwc-section-label">{{ t("eval.workbench.queryLabel") }}</div>
      <div class="gwc-query-row">
        <span class="gwc-query-text" data-test="gwc-query-text">{{ queryText }}</span>
        <ElTag v-if="rank !== null" size="small" type="info">
          {{ t("eval.workbench.rankLabel", { rank }) }}
        </ElTag>
      </div>

      <div class="gwc-divider" />

      <div class="gwc-section-label">{{ t("eval.workbench.productTitle") }}</div>
      <div class="gwc-product-card">
        <img
          v-if="product.image_url"
          :src="product.image_url"
          :alt="product.title"
          class="gwc-product-img"
        />
        <div class="gwc-product-body">
          <div class="gwc-product-title" data-test="gwc-product-title">{{ product.title }}</div>
          <div class="gwc-meta-row">
            <span v-if="product.category" class="gwc-meta-chip">
              {{ t("eval.workbench.categoryLabel") }}: {{ product.category }}
            </span>
            <span v-if="product.price" class="gwc-meta-chip gwc-mono">
              {{ t("eval.workbench.priceLabel") }}: {{ product.price }}
            </span>
            <span class="gwc-meta-chip gwc-mono">
              {{ t("eval.workbench.itemIdLabel") }}: {{ product.item_id }}
            </span>
          </div>
          <div v-if="attrEntries.length > 0" class="gwc-attrs">
            <span v-for="[k, v] in attrEntries" :key="k" class="gwc-attr-tag">
              {{ k }}: {{ v }}
            </span>
          </div>
        </div>
      </div>
      <slot name="context-extra" />
    </div>

    <div class="gwc-pane gwc-pane--grading">
      <div class="gwc-grade-head">
        <span class="gwc-section-label">{{ t("eval.workbench.gradeTitle") }}</span>
        <span class="gwc-shortcut-hint">
          {{ t("eval.workbench.shortcutHint", { max: gradeOptions.length - 1 }) }}
        </span>
      </div>

      <div class="gwc-grade-buttons">
        <button
          v-for="opt in gradeOptions"
          :key="opt.value"
          type="button"
          class="gwc-grade-btn"
          :class="{
            'is-active': selectedGrade === opt.value,
            [`is-grade-${opt.value}`]: true,
          }"
          :data-test="`gwc-grade-btn-${opt.value}`"
          @click="selectGrade(opt.value)"
        >
          <span class="gwc-grade-num">{{ opt.value }}</span>
          <span class="gwc-grade-label">{{ opt.label }}</span>
        </button>
      </div>

      <div v-if="availableSymptomTags.length > 0" class="gwc-block">
        <div class="gwc-section-label">
          {{ t("eval.workbench.symptomTitle") }}
          <span v-if="symptomRequired" class="gwc-required">*</span>
        </div>
        <div class="gwc-chip-group">
          <button
            v-for="tag in availableSymptomTags"
            :key="tag.key"
            type="button"
            class="gwc-chip-btn"
            :class="{ 'is-selected': selectedTags.includes(tag.key) }"
            :data-test="`gwc-symptom-${tag.key}`"
            @click="toggleTag(tag.key)"
          >
            {{ tag.label }}
          </button>
        </div>
      </div>

      <div class="gwc-block">
        <div class="gwc-section-label">
          {{ t("eval.workbench.reasonLabel") }}
          <span v-if="requireReason" class="gwc-required">*</span>
        </div>
        <ElInput
          v-model="reason"
          type="textarea"
          :rows="3"
          :placeholder="t('eval.workbench.reasonPlaceholder')"
          data-test="gwc-reason-input"
        />
      </div>

      <div v-if="validationError" class="gwc-error" data-test="gwc-validation-error">
        {{ validationError }}
      </div>

      <div class="gwc-actions">
        <ElButton v-if="showSkip" @click="emit('skip')">
          {{ t("eval.workbench.skip") }}
        </ElButton>
        <ElButton
          type="primary"
          :loading="submitting"
          :disabled="selectedGrade === null"
          data-test="gwc-submit-btn"
          @click="handleSubmit"
        >
          {{ submitLabel || t("eval.workbench.submit") }}
        </ElButton>
      </div>
    </div>
  </div>
</template>

<style scoped>
.gwc-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr);
  gap: 16px;
}
.gwc-pane {
  background: var(--vq-surface);
  border: 1px solid var(--vq-border);
  border-radius: var(--vq-radius-md);
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.gwc-section-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--vq-ink-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.gwc-query-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.gwc-query-text {
  font-size: 20px;
  font-weight: 600;
  color: var(--vq-ink);
}
.gwc-divider {
  height: 1px;
  background: var(--vq-border);
}
.gwc-product-card {
  display: flex;
  gap: 14px;
  align-items: flex-start;
}
.gwc-product-img {
  width: 84px;
  height: 84px;
  object-fit: cover;
  border-radius: var(--vq-radius-sm);
  border: 1px solid var(--vq-border);
  flex-shrink: 0;
}
.gwc-product-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.gwc-product-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--vq-ink);
  line-height: 1.45;
}
.gwc-meta-row,
.gwc-attrs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.gwc-meta-chip {
  font-size: 12px;
  color: var(--vq-ink-secondary);
  background: var(--vq-surface-muted);
  border: 1px solid var(--vq-border);
  border-radius: var(--vq-radius-sm);
  padding: 2px 8px;
}
.gwc-attr-tag {
  font-size: 11px;
  color: var(--vq-ink-muted);
  background: var(--vq-surface-muted);
  border-radius: 4px;
  padding: 2px 6px;
}
.gwc-mono {
  font-family: var(--vq-font-mono);
}
.gwc-grade-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.gwc-shortcut-hint {
  font-size: 12px;
  color: var(--vq-ink-muted);
}
.gwc-grade-buttons {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(90px, 1fr));
  gap: 8px;
}
.gwc-grade-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 12px 8px;
  border-radius: var(--vq-radius-sm);
  border: 1px solid var(--vq-border);
  background: var(--vq-surface);
  cursor: pointer;
  transition: border-color 0.15s, background-color 0.15s;
}
.gwc-grade-btn:hover {
  border-color: var(--vq-accent);
}
.gwc-grade-btn.is-active {
  border-color: var(--vq-accent);
  background: var(--vq-accent-soft);
}
.gwc-grade-num {
  font-size: 18px;
  font-weight: 700;
  font-family: var(--vq-font-mono);
  color: var(--vq-ink);
}
.gwc-grade-label {
  font-size: 12px;
  color: var(--vq-ink-secondary);
}
.gwc-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.gwc-chip-group {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.gwc-chip-btn {
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid var(--vq-border);
  background: var(--vq-surface);
  color: var(--vq-ink-secondary);
  font-size: 12px;
  cursor: pointer;
}
.gwc-chip-btn.is-selected {
  border-color: var(--vq-accent);
  background: var(--vq-accent-soft);
  color: var(--vq-accent);
  font-weight: 600;
}
.gwc-required {
  color: var(--el-color-danger);
  margin-left: 2px;
}
.gwc-error {
  font-size: 12px;
  color: var(--el-color-danger);
}
.gwc-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: auto;
}
@media (max-width: 900px) {
  .gwc-grid {
    grid-template-columns: 1fr;
  }
}
</style>
