<script setup lang="ts">
import { ElTabPane, ElTabs } from "element-plus";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute } from "vue-router";

const props = defineProps<{
  active: "tasks" | "arbitration";
}>();

const { t } = useI18n();
const route = useRoute();

const roundId = computed(() =>
  typeof route.query.round_id === "string" ? route.query.round_id : "",
);

function target(path: string) {
  return roundId.value ? { path, query: { round_id: roundId.value } } : { path };
}
</script>

<template>
  <ElTabs
    :model-value="props.active"
    class="eval-workbench-tabs"
    data-test="eval-workbench-tabs"
  >
    <ElTabPane :label="t('eval.workbenchTabs.tasks')" name="tasks">
      <template #label>
        <RouterLink
          :to="target('/eval/tasks')"
          class="eval-workbench-tabs__link"
          :data-test="'eval-workbench-tab-tasks'"
        >
          {{ t("eval.workbenchTabs.tasks") }}
        </RouterLink>
      </template>
    </ElTabPane>
    <ElTabPane :label="t('eval.workbenchTabs.arbitration')" name="arbitration">
      <template #label>
        <RouterLink
          :to="target('/eval/arbitration')"
          class="eval-workbench-tabs__link"
          :data-test="'eval-workbench-tab-arbitration'"
        >
          {{ t("eval.workbenchTabs.arbitration") }}
        </RouterLink>
      </template>
    </ElTabPane>
  </ElTabs>
</template>
