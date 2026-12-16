<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { rulesApi, type RuleBlocklistEnvelope } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import AppButton from "../../ui-kit/AppButton.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import { formatTime, prettyJson } from "../../utils/format";

const { t } = useI18n();
const entriesInput = ref("[]");
const submitting = ref(false);
const actionError = ref("");

const state = useAsyncData(
  () => rulesApi.getActiveBlocklist(),
  {} as RuleBlocklistEnvelope,
);

const summary = computed(() => {
  const data = state.data.value;
  const entries = [
    ...(data.blocked_queries ?? []),
    ...(data.blocked_items ?? []),
    ...(data.blocked_categories ?? []),
    ...(data.blocked_shops ?? []),
  ];
  return {
    version: data.blocklist_version ?? "—",
    count: entries.length,
    updated_at: data.compiled_at,
    entries,
  };
});

async function addEntries() {
  actionError.value = "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(entriesInput.value);
  } catch {
    actionError.value = t("rules.blocklist.invalidJson");
    return;
  }
  if (!Array.isArray(parsed)) {
    actionError.value = t("rules.blocklist.invalidJson");
    return;
  }
  submitting.value = true;
  try {
    await rulesApi.addBlocklistEntries(parsed);
    entriesInput.value = "[]";
    await state.run();
  } catch {
    actionError.value = t("rules.blocklist.failed");
  } finally {
    submitting.value = false;
  }
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="rules-blocklist-page">
    <PageHeader
      :eyebrow="t('rules.blocklist.eyebrow')"
      :title="t('rules.blocklist.title')"
      :subtitle="t('rules.blocklist.subtitle')"
    />
    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('rules.blocklist.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <template v-else>
      <section class="sl-card sl-stack" data-test="blocklist-active">
        <h2 class="sl-card__title">{{ t("rules.blocklist.activeTitle") }}</h2>
        <div class="sl-grid">
          <div class="sl-metric">
            <span class="sl-metric__label">{{ t("rules.blocklist.colVersion") }}</span>
            <span class="sl-metric__value">{{ summary.version }}</span>
          </div>
          <div class="sl-metric">
            <span class="sl-metric__label">{{ t("rules.blocklist.colEntries") }}</span>
            <span class="sl-metric__value">{{ summary.count }}</span>
          </div>
          <div class="sl-metric">
            <span class="sl-metric__label">{{ t("rules.blocklist.colUpdatedAt") }}</span>
            <span class="sl-metric__value" style="font-size: 15px">{{ formatTime(summary.updated_at) }}</span>
          </div>
        </div>
        <pre v-if="summary.entries.length > 0" class="sl-textarea" style="overflow: auto">{{ prettyJson(summary.entries) }}</pre>
        <p v-else class="sl-card__description">{{ t("rules.blocklist.empty") }}</p>
      </section>

      <section class="sl-card sl-stack">
        <h2 class="sl-card__title">{{ t("rules.blocklist.addTitle") }}</h2>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.blocklist.entriesLabel") }}</span>
          <textarea
            v-model="entriesInput"
            class="sl-textarea"
            :placeholder="t('rules.blocklist.entriesPlaceholder')"
            data-test="blocklist-entries"
          />
        </label>
        <div class="sl-inline">
          <AppButton variant="primary" :loading="submitting" test-id="blocklist-submit" @click="addEntries">
            {{ submitting ? t("rules.blocklist.adding") : t("rules.blocklist.addAction") }}
          </AppButton>
        </div>
        <p v-if="actionError" class="sl-form-error" role="alert">{{ actionError }}</p>
      </section>
    </template>
  </div>
</template>
