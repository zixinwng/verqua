<script setup lang="ts">
import { ElButton, ElDropdown, ElDropdownMenu } from "element-plus";
import { useI18n } from "vue-i18n";

defineProps<{
  testId?: string;
  disabled?: boolean;
  loading?: boolean;
}>();

const { t } = useI18n();
</script>

<template>
  <ElDropdown trigger="click" placement="bottom-end">
    <ElButton
      size="small"
      :data-test="testId"
      :disabled="disabled"
      :loading="loading"
    >
      {{ t("common.moreActions") }}
    </ElButton>
    <template #dropdown>
      <ElDropdownMenu>
        <slot />
      </ElDropdownMenu>
    </template>
  </ElDropdown>
</template>
