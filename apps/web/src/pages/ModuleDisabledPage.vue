<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";
import PageHeader from "../ui-kit/PageHeader.vue";

const { t } = useI18n();
const route = useRoute();

const moduleKey = computed(() => String(route.params.module ?? ""));
const moduleLabel = computed(() => {
  const key = `modules.${moduleKey.value}.name`;
  const translated = t(key);
  return translated === key ? moduleKey.value : translated;
});
</script>

<template>
  <div class="sl-stack" data-test="module-disabled-page">
    <PageHeader
      :eyebrow="t('common.notice')"
      :title="t('moduleDisabled.title')"
      :subtitle="t('moduleDisabled.subtitle', { module: moduleLabel })"
    />
    <div class="sl-banner sl-banner--warning" role="alert" data-test="module-disabled-banner">
      <span>{{ t("moduleDisabled.hint") }}</span>
    </div>
    <div class="sl-inline">
      <router-link class="sl-button sl-button--primary sl-button--sm" to="/overview">
        {{ t("moduleDisabled.backOverview") }}
      </router-link>
      <router-link class="sl-button sl-button--secondary sl-button--sm" to="/admin/modules">
        {{ t("moduleDisabled.openAdmin") }}
      </router-link>
    </div>
  </div>
</template>
