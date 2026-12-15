<script setup lang="ts">
import { useI18n } from "vue-i18n";
import EmptyState from "../ui-kit/EmptyState.vue";

const { t } = useI18n();
</script>

<template>
  <div class="sl-login" data-test="not-found-page">
    <div class="sl-login__card">
      <EmptyState :title="t('notFound.title')" :description="t('notFound.subtitle')">
        <template #actions>
          <router-link class="sl-button sl-button--primary sl-button--sm" to="/overview">
            {{ t("notFound.backOverview") }}
          </router-link>
        </template>
      </EmptyState>
    </div>
  </div>
</template>
