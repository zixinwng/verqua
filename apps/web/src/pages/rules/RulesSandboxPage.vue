<script setup lang="ts">
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import { rulesApi, type SandboxPreviewResult } from "../../api/client";
import AppButton from "../../ui-kit/AppButton.vue";
import AppInput from "../../ui-kit/AppInput.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import { prettyJson } from "../../utils/format";

const { t } = useI18n();
const query = ref("");
const rulesetId = ref("");
const previewing = ref(false);
const errorText = ref("");
const result = ref<SandboxPreviewResult | Record<string, unknown> | null>(null);

async function runPreview() {
  if (!query.value.trim()) return;
  previewing.value = true;
  errorText.value = "";
  try {
    result.value = await rulesApi.previewSandbox({
      query: query.value.trim(),
      ...(rulesetId.value.trim() ? { ruleset_id: rulesetId.value.trim() } : {}),
    });
  } catch {
    errorText.value = t("rules.sandbox.failed");
  } finally {
    previewing.value = false;
  }
}
</script>

<template>
  <div class="sl-stack" data-test="rules-sandbox-page">
    <PageHeader
      :eyebrow="t('rules.sandbox.eyebrow')"
      :title="t('rules.sandbox.title')"
      :subtitle="t('rules.sandbox.subtitle')"
    />
    <section class="sl-card sl-stack">
      <p class="sl-card__description">{{ t("rules.sandbox.hint") }}</p>
      <div class="sl-form-grid">
        <AppInput
          v-model="query"
          :label="t('rules.sandbox.queryLabel')"
          :placeholder="t('rules.sandbox.queryPlaceholder')"
          test-id="sandbox-query"
        />
        <AppInput
          v-model="rulesetId"
          :label="t('rules.sandbox.rulesetLabel')"
          test-id="sandbox-ruleset"
        />
        <AppButton variant="primary" :loading="previewing" test-id="sandbox-run" @click="runPreview">
          {{ previewing ? t("rules.sandbox.previewing") : t("rules.sandbox.previewAction") }}
        </AppButton>
      </div>
      <p v-if="errorText" class="sl-form-error" role="alert">{{ errorText }}</p>
    </section>

    <section class="sl-card sl-stack" data-test="sandbox-result">
      <h2 class="sl-card__title">{{ t("rules.sandbox.resultTitle") }}</h2>
      <pre v-if="result" class="sl-textarea" style="overflow: auto">{{ prettyJson(result) }}</pre>
      <p v-else class="sl-card__description">{{ t("rules.sandbox.resultEmpty") }}</p>
    </section>
  </div>
</template>
