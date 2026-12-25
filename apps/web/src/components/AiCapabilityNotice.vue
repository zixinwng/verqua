<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import { ElAlert, ElButton } from "element-plus";
import type { ProjectAiCapabilityKey } from "../api/client";
import { canAccessAdmin } from "../navigation";
import { useAuthStore } from "../stores/auth";
import { aiCapabilityLabelKey } from "../utils/aiCapability";

const props = defineProps<{
  capability: ProjectAiCapabilityKey;
  masterDisabled?: boolean;
  compact?: boolean;
}>();

const { t } = useI18n();
const router = useRouter();
const auth = useAuthStore();

const isAdmin = computed(() => canAccessAdmin(auth.role));
const title = computed(() =>
  props.masterDisabled
    ? t("aiCapability.disabledMasterNotice")
    : t("aiCapability.disabledNotice", { capability: t(aiCapabilityLabelKey(props.capability)) }),
);

function goProjects() {
  void router.push("/admin/projects");
}
</script>

<template>
  <ElAlert
    type="info"
    :closable="false"
    show-icon
    :class="compact ? 'ai-cap-notice ai-cap-notice--compact' : 'ai-cap-notice'"
    :data-test="`ai-capability-notice-${capability}`"
  >
    <template #title>
      <div class="ai-cap-notice__row">
        <span>{{ title }}</span>
        <ElButton
          v-if="isAdmin"
          type="primary"
          link
          size="small"
          data-test="ai-capability-go-projects"
          @click="goProjects"
        >
          {{ t("aiCapability.goProjectSettings") }}
        </ElButton>
        <span v-else class="ai-cap-notice__hint">{{ t("aiCapability.contactAdmin") }}</span>
      </div>
    </template>
  </ElAlert>
</template>

<style scoped>
.ai-cap-notice__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.ai-cap-notice__hint {
  font-weight: 400;
  color: var(--text-secondary);
}

.ai-cap-notice--compact {
  padding-block: 6px;
}
</style>
