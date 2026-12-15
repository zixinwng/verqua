<script setup lang="ts">
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import { casesApi } from "../../api/client";
import AppButton from "../../ui-kit/AppButton.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";

const { t } = useI18n();
const source = ref<"eval" | "api">("eval");
const payload = ref("[]");
const importing = ref(false);
const errorText = ref("");
const result = ref<{ created?: number; skipped?: number; imported?: number } | null>(null);

async function submitImport() {
  errorText.value = "";
  result.value = null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload.value);
  } catch {
    errorText.value = t("cases.import.invalidJson");
    return;
  }
  importing.value = true;
  try {
    const body = Array.isArray(parsed)
      ? { source: source.value, items: parsed }
      : { source: source.value, ...(parsed as Record<string, unknown>) };
    result.value = await casesApi.importCases(body);
  } catch {
    errorText.value = t("cases.import.failed");
  } finally {
    importing.value = false;
  }
}
</script>

<template>
  <div class="sl-stack" data-test="cases-import-page">
    <PageHeader
      :eyebrow="t('cases.import.eyebrow')"
      :title="t('cases.import.title')"
      :subtitle="t('cases.import.subtitle')"
    />
    <section class="sl-card sl-stack">
      <p class="sl-card__description">{{ t("cases.import.hint") }}</p>
      <div class="sl-form-grid">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.import.sourceLabel") }}</span>
          <select v-model="source" class="sl-select" data-test="import-source">
            <option value="eval">{{ t("cases.import.sourceEval") }}</option>
            <option value="api">{{ t("cases.import.sourceApi") }}</option>
          </select>
        </label>
      </div>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("cases.import.payloadLabel") }}</span>
        <textarea
          v-model="payload"
          class="sl-textarea"
          :placeholder="t('cases.import.payloadPlaceholder')"
          data-test="import-payload"
        />
      </label>
      <div class="sl-inline">
        <AppButton variant="primary" :loading="importing" test-id="import-submit" @click="submitImport">
          {{ importing ? t("cases.import.importing") : t("cases.import.importAction") }}
        </AppButton>
      </div>
      <p v-if="errorText" class="sl-form-error" role="alert" data-test="import-error">{{ errorText }}</p>
    </section>

    <section v-if="result" class="sl-card sl-stack" data-test="import-result">
      <h2 class="sl-card__title">{{ t("cases.import.resultTitle") }}</h2>
      <div class="sl-grid">
        <div class="sl-metric">
          <span class="sl-metric__label">{{ t("cases.import.resultCreated") }}</span>
          <span class="sl-metric__value">{{ result.created ?? result.imported ?? 0 }}</span>
        </div>
        <div class="sl-metric">
          <span class="sl-metric__label">{{ t("cases.import.resultSkipped") }}</span>
          <span class="sl-metric__value">{{ result.skipped ?? 0 }}</span>
        </div>
      </div>
    </section>
  </div>
</template>
