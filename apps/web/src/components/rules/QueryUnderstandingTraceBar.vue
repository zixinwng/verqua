<script setup lang="ts">
import { ElButton, ElDialog, ElTag } from "element-plus";
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import type { ParsedQuery, QueryEntityType } from "../../api/types";

defineProps<{
  rawQuery?: string;
  effectiveQuery?: string;
  parsedQuery?: ParsedQuery | null;
  esDslPreview?: Record<string, unknown> | null;
}>();

const { t } = useI18n();
const dslOpen = ref(false);

function tagType(entityType: QueryEntityType): "primary" | "success" | "warning" | "info" | "danger" {
  switch (entityType) {
    case "product":
    case "category":
      return "primary";
    case "brand":
    case "model":
      return "success";
    case "attribute":
      return "warning";
    case "modifier":
      return "danger";
    case "stopword":
    default:
      return "info";
  }
}

function entityLabel(entityType: QueryEntityType): string {
  return t(`qu.entities.${entityType}`);
}
</script>

<template>
  <div
    v-if="parsedQuery || esDslPreview || (effectiveQuery && rawQuery && effectiveQuery !== rawQuery)"
    class="qu-trace-bar"
    data-test="qu-trace-bar"
  >
    <div class="qu-trace-bar__flow">
      <div
        v-if="effectiveQuery && rawQuery && effectiveQuery !== rawQuery"
        class="qu-trace-step"
        data-test="qu-trace-rewrite"
      >
        <span class="qu-trace-step__label">{{ t("qu.trace.rewrite") }}</span>
        <code>{{ rawQuery }}</code>
        <span>→</span>
        <code>{{ effectiveQuery }}</code>
      </div>

      <div v-if="parsedQuery && parsedQuery.terms.length > 0" class="qu-trace-step">
        <span class="qu-trace-step__label">{{ t("qu.trace.terms") }}</span>
        <div class="qu-trace-chips">
          <span
            v-for="(term, idx) in parsedQuery.terms"
            :key="`${term.text}-${idx}`"
            class="qu-chip-group"
            :data-test="`qu-term-chip-${idx}`"
          >
            <ElTag
              size="small"
              :type="tagType(term.entity_type)"
              :effect="term.entity_type === 'stopword' ? 'plain' : 'light'"
            >
              <span>{{ term.text }}</span>
              <span class="qu-chip-meta">
                {{ entityLabel(term.entity_type) }}
                <template v-if="term.weight > 0">· {{ term.weight }}</template>
                <template v-if="term.required"> · MUST</template>
                <template v-else-if="term.entity_type !== 'stopword' && term.entity_type !== 'modifier'">
                  · SHOULD
                </template>
              </span>
            </ElTag>
            <ElTag
              v-for="syn in term.synonyms ?? []"
              :key="syn"
              size="small"
              type="info"
              effect="plain"
              class="qu-syn-badge"
            >
              ≈ {{ syn }}
            </ElTag>
          </span>
        </div>
      </div>

      <div
        v-if="parsedQuery?.extracted_sort"
        class="qu-trace-step"
        data-test="qu-trace-sort"
      >
        <span class="qu-trace-step__label">{{ t("qu.trace.sort") }}</span>
        <ElTag size="small" type="danger" effect="plain">
          {{ parsedQuery.extracted_sort.field }} {{ parsedQuery.extracted_sort.order }}
        </ElTag>
      </div>

      <div
        v-if="parsedQuery?.extracted_filters && parsedQuery.extracted_filters.length > 0"
        class="qu-trace-step"
        data-test="qu-trace-filters"
      >
        <span class="qu-trace-step__label">{{ t("qu.trace.filters") }}</span>
        <ElTag
          v-for="(f, idx) in parsedQuery.extracted_filters"
          :key="idx"
          size="small"
          type="warning"
          effect="plain"
        >
          {{ f.field }} {{ f.op }}
          <template v-if="f.gte !== undefined"> ≥{{ f.gte }}</template>
          <template v-if="f.lte !== undefined"> ≤{{ f.lte }}</template>
        </ElTag>
      </div>
    </div>

    <ElButton
      v-if="esDslPreview"
      size="small"
      data-test="qu-view-dsl-btn"
      @click="dslOpen = true"
    >
      {{ t("qu.trace.viewDsl") }}
    </ElButton>

    <ElDialog
      v-model="dslOpen"
      :title="t('qu.trace.dslDialogTitle')"
      width="720px"
      append-to-body
      data-test="es-dsl-preview-dialog"
    >
      <pre class="qu-dsl-pre">{{ JSON.stringify(esDslPreview, null, 2) }}</pre>
    </ElDialog>
  </div>
</template>

<style scoped>
.qu-trace-bar {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  background: var(--surface-muted);
  flex-wrap: wrap;
}
.qu-trace-bar__flow {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1;
  min-width: 240px;
}
.qu-trace-step {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
}
.qu-trace-step__label {
  font-weight: 600;
  color: var(--text-secondary);
  margin-right: 4px;
}
.qu-trace-chips {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.qu-chip-group {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.qu-chip-meta {
  opacity: 0.78;
  font-size: 11px;
  margin-left: 4px;
}
.qu-syn-badge {
  font-size: 11px;
}
.qu-dsl-pre {
  margin: 0;
  padding: 12px;
  background: var(--surface-muted);
  border-radius: 6px;
  font-family: var(--font-mono);
  font-size: 12px;
  max-height: 440px;
  overflow: auto;
}
</style>
