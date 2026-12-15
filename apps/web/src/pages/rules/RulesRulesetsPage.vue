<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { rulesApi, type RuleSet } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import AppButton from "../../ui-kit/AppButton.vue";
import AppInput from "../../ui-kit/AppInput.vue";
import DataTable from "../../ui-kit/DataTable.vue";
import type { DataTableColumn, DataTableRow } from "../../ui-kit/types";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const newName = ref("");
const creating = ref(false);
const createError = ref("");

const state = useAsyncData(() => rulesApi.listRulesets(), [] as RuleSet[]);

const columns: DataTableColumn[] = [
  { key: "name", label: t("rules.rulesets.colName") },
  { key: "slug", label: t("rules.rulesets.colSlug"), mono: true },
  { key: "created_at", label: t("rules.rulesets.colCreatedAt") },
];

function toRows(items: RuleSet[]): DataTableRow[] {
  return items.map((item) => ({
    id: item.id,
    name: item.name ?? "—",
    slug: item.slug ?? "—",
    created_at: item.created_at,
  }));
}

async function createRuleset() {
  if (!newName.value.trim()) return;
  creating.value = true;
  createError.value = "";
  try {
    await rulesApi.createRuleset({ name: newName.value.trim() });
    newName.value = "";
    await state.run();
  } catch {
    createError.value = t("rules.rulesets.createFailed");
  } finally {
    creating.value = false;
  }
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="rules-rulesets-page">
    <PageHeader
      :eyebrow="t('rules.rulesets.eyebrow')"
      :title="t('rules.rulesets.title')"
      :subtitle="t('rules.rulesets.subtitle')"
    />
    <section class="sl-card sl-stack">
      <h2 class="sl-card__title">{{ t("rules.rulesets.createTitle") }}</h2>
      <div class="sl-form-grid">
        <AppInput
          v-model="newName"
          :placeholder="t('rules.rulesets.createPlaceholder')"
          test-id="ruleset-name-input"
        />
        <AppButton variant="primary" :loading="creating" test-id="ruleset-create-button" @click="createRuleset">
          {{ creating ? t("common.creating") : t("rules.rulesets.createAction") }}
        </AppButton>
      </div>
      <p v-if="createError" class="sl-form-error" role="alert">{{ createError }}</p>
    </section>

    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('rules.rulesets.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <DataTable
      v-else
      :columns="columns"
      :rows="toRows(state.data.value)"
      :loading="state.loading.value"
      :loading-label="t('common.loading')"
      :empty-title="t('rules.rulesets.empty')"
      :empty-description="t('rules.rulesets.emptyHint')"
      test-id="rules-rulesets-table"
    >
      <template #cell-created_at="{ value }">{{ formatTime(value) }}</template>
    </DataTable>
  </div>
</template>
