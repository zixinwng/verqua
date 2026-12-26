<script setup lang="ts">
import { ElButton } from "element-plus";
import { computed, onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { platformApi, type LlmProvider } from "../api/client";
import { useAsyncData } from "../composables/useAsyncData";
import { canAccessAdmin } from "../navigation";
import { useAuthStore } from "../stores/auth";
import { hasUsableDefaultLlm } from "../utils/llm";

const { t } = useI18n();
const auth = useAuthStore();
const state = useAsyncData(() => platformApi.listLlmProviders(), [] as LlmProvider[]);
const isAdmin = computed(() => canAccessAdmin(auth.role));
const visible = computed(
  () => state.loaded.value && !state.error.value && !hasUsableDefaultLlm(state.data.value),
);

onMounted(state.run);
</script>

<template>
  <div
    v-if="visible"
    class="sl-banner sl-banner--warning"
    role="status"
    data-test="llm-fallback-banner"
  >
    <span>{{ t("llmFallback.banner") }}</span>
    <ElButton
      tag="router-link"
      size="small"
      v-if="isAdmin"
      to="/admin/llm"
      data-test="llm-config-link"
    >
      {{ t("llmFallback.configureAction") }}
    </ElButton>
    <span v-else class="sl-field__hint">{{ t("llmFallback.contactAdmin") }}</span>
  </div>
</template>
