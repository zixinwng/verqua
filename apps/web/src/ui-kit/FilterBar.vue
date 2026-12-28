<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { ElButton } from "element-plus";

const props = withDefaults(
  defineProps<{
    appliedCount?: number;
    resetLabel?: string;
  }>(),
  {
    appliedCount: 0,
    resetLabel: undefined,
  },
);

const emit = defineEmits<{
  reset: [];
}>();

const { t } = useI18n();
const resolvedResetLabel = computed(() => props.resetLabel ?? t("common.reset"));
</script>

<template>
  <search class="sl-filter-bar">
    <div v-if="$slots.primary" class="sl-filter-bar__primary">
      <slot name="primary" />
    </div>

    <div class="sl-filter-bar__fields">
      <slot />
    </div>

    <div v-if="$slots.actions || props.appliedCount > 0" class="sl-filter-bar__actions">
      <slot name="actions" />
      <ElButton
        v-if="props.appliedCount > 0"
        size="small"
        text
        class="sl-filter-bar__reset"
        data-test="filter-reset"
        @click="emit('reset')"
      >
        {{ resolvedResetLabel }}
      </ElButton>
    </div>
  </search>
</template>
