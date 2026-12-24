<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import WorkflowGuide from "../../ui-kit/WorkflowGuide.vue";
import type { WorkflowStageItem } from "../../ui-kit/types";

type CasesStage = "discover" | "clusters";

const props = defineProps<{ stage: CasesStage }>();
const { t } = useI18n();

const stages = computed<WorkflowStageItem[]>(() => [
  {
    key: "discover",
    label: t("cases.stages.discover"),
    status: props.stage === "discover" ? "current" : "done",
  },
  {
    key: "clusters",
    label: t("cases.stages.clusters"),
    status: props.stage === "clusters" ? "current" : "upcoming",
  },
]);
</script>

<template>
  <WorkflowGuide :stages="stages" :hint="t('cases.stages.hint')">
    <template #actions>
      <RouterLink
        v-if="stage === 'discover'"
        class="sl-button sl-button--secondary sl-button--sm"
        to="/cases/clusters"
        data-test="cases-next-clusters"
      >
        {{ t("cases.stages.goClusters") }}
      </RouterLink>
      <RouterLink
        v-else
        class="sl-button sl-button--ghost sl-button--sm"
        to="/cases/items"
        data-test="cases-back-discover"
      >
        {{ t("cases.stages.backDiscover") }}
      </RouterLink>
    </template>
  </WorkflowGuide>
</template>
