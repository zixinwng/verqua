<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import WorkflowGuide from "../../ui-kit/WorkflowGuide.vue";
import type { WorkflowStageItem } from "../../ui-kit/types";

type CasesStage = "discover" | "induct" | "govern";

const props = defineProps<{ stage: CasesStage }>();
const { t } = useI18n();

const stages = computed<WorkflowStageItem[]>(() => [
  {
    key: "discover",
    label: t("cases.stages.discover"),
    status: props.stage === "discover" ? "current" : "done",
  },
  {
    key: "induct",
    label: t("cases.stages.induct"),
    status:
      props.stage === "induct"
        ? "current"
        : props.stage === "govern"
          ? "done"
          : "upcoming",
  },
  {
    key: "govern",
    label: t("cases.stages.govern"),
    status: props.stage === "govern" ? "current" : "upcoming",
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
        data-test="cases-next-induct"
      >
        {{ t("cases.stages.goInduct") }}
      </RouterLink>
      <RouterLink
        v-else-if="stage === 'induct'"
        class="sl-button sl-button--secondary sl-button--sm"
        to="/cases/governance"
        data-test="cases-next-govern"
      >
        {{ t("cases.stages.goGovern") }}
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
