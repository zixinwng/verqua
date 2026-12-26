<script setup lang="ts">
import { ElButton } from "element-plus";
import { useI18n } from "vue-i18n";
import EmptyState from "../ui-kit/EmptyState.vue";

const { t } = useI18n();
</script>

<template>
  <div class="sl-login" data-test="not-found-page">
    <div class="sl-login__card">
      <EmptyState :title="t('notFound.title')" :description="t('notFound.subtitle')">
        <template #actions>
          <ElButton
            tag="router-link"
            type="primary"
            size="small"
            to="/overview"
          >
            {{ t("notFound.backOverview") }}
          </ElButton>
        </template>
      </EmptyState>
    </div>
  </div>
</template>
