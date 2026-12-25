<script setup lang="ts">
import {
  ElAlert,
  ElButton,
  ElDialog,
  ElInput,
  ElMessage,
  ElTabPane,
  ElTabs,
} from "element-plus";
import { ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  rankingApi,
  type RankingDeploySnippets,
  type RankingEndpoint,
  type RankingEndpointTestResponse,
} from "../../api/ranking";
import StatusBadge from "../../ui-kit/StatusBadge.vue";

const props = defineProps<{
  modelValue: boolean;
  endpoint: RankingEndpoint | null;
}>();

const emit = defineEmits<{
  (event: "update:modelValue", value: boolean): void;
  (event: "tested"): void;
}>();

const { t } = useI18n();

const activeTab = ref<"docker" | "k8s" | "external">("docker");
const snippets = ref<RankingDeploySnippets | null>(null);
const probeQuery = ref("wireless noise cancelling headphones");
const testing = ref(false);
const testResult = ref<RankingEndpointTestResponse | null>(null);

watch(
  () => [props.modelValue, props.endpoint?.id] as const,
  async ([open, id]) => {
    if (!open || !id) return;
    testResult.value = null;
    try {
      const res = await rankingApi.getDeploySnippets(id);
      snippets.value = res.snippets;
    } catch {
      snippets.value = null;
    }
  },
);

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    ElMessage.success(t("rankingModels.actions.copied"));
  } catch {
    ElMessage.info(text.slice(0, 60));
  }
}

async function runTest() {
  if (!props.endpoint) return;
  testing.value = true;
  try {
    const res = await rankingApi.testEndpoint(props.endpoint.id, probeQuery.value);
    testResult.value = res;
    if (res.status === "healthy") {
      ElMessage.success(t("rankingModels.deployWizard.testPassed"));
    } else {
      ElMessage.warning(t("rankingModels.deployWizard.testFailed"));
    }
    emit("tested");
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t("rankingModels.deployWizard.testFailed"));
  } finally {
    testing.value = false;
  }
}
</script>

<template>
  <ElDialog
    :model-value="modelValue"
    :title="t('rankingModels.deployWizard.title')"
    width="740px"
    align-center
    destroy-on-close
    data-test="ranking-deploy-wizard-dialog"
    @update:model-value="(val) => emit('update:modelValue', Boolean(val))"
  >
    <div v-if="endpoint" class="sl-stack">
      <ElTabs v-model="activeTab">
        <ElTabPane :label="t('rankingModels.deployWizard.tabDocker')" name="docker">
          <ElAlert
            type="info"
            :title="t('rankingModels.deployWizard.dockerSteps')"
            :closable="false"
            show-icon
          />
          <div class="snippet-block">
            <div class="snippet-header">
              <strong>{{ t("rankingModels.deployWizard.dockerRunTitle") }}</strong>
              <ElButton size="small" @click="copyText(snippets?.docker_run ?? '')">
                {{ t("rankingModels.actions.copy") }}
              </ElButton>
            </div>
            <pre class="snippet-code">{{ snippets?.docker_run }}</pre>
          </div>
          <div class="snippet-block">
            <div class="snippet-header">
              <strong>{{ t("rankingModels.deployWizard.dockerComposeTitle") }}</strong>
              <ElButton size="small" @click="copyText(snippets?.docker_compose ?? '')">
                {{ t("rankingModels.actions.copy") }}
              </ElButton>
            </div>
            <pre class="snippet-code">{{ snippets?.docker_compose }}</pre>
          </div>
        </ElTabPane>

        <ElTabPane :label="t('rankingModels.deployWizard.tabK8s')" name="k8s">
          <div class="snippet-block">
            <div class="snippet-header">
              <strong>{{ t("rankingModels.deployWizard.k8sTitle") }}</strong>
              <ElButton size="small" @click="copyText(snippets?.k8s_yaml ?? '')">
                {{ t("rankingModels.actions.copy") }}
              </ElButton>
            </div>
            <pre class="snippet-code">{{ snippets?.k8s_yaml }}</pre>
          </div>
        </ElTabPane>

        <ElTabPane :label="t('rankingModels.deployWizard.tabExternal')" name="external">
          <div class="snippet-block">
            <div class="snippet-header">
              <strong>{{ t("rankingModels.deployWizard.curlTitle") }}</strong>
              <ElButton size="small" @click="copyText(snippets?.curl_test ?? '')">
                {{ t("rankingModels.actions.copy") }}
              </ElButton>
            </div>
            <pre class="snippet-code">{{ snippets?.curl_test }}</pre>
          </div>
        </ElTabPane>
      </ElTabs>

      <div class="probe-box">
        <div class="sl-inline">
          <ElInput v-model="probeQuery" :placeholder="t('rankingModels.deployWizard.probeQuery')" />
          <ElButton
            type="primary"
            :loading="testing"
            data-test="deploy-test-connection-btn"
            @click="runTest"
          >
            {{ t("rankingModels.actions.testConnection") }}
          </ElButton>
        </div>
        <div v-if="testResult" class="probe-result" data-test="deploy-test-result">
          <div class="sl-inline sl-wrap">
            <span>{{ t("rankingModels.deployWizard.healthStatus") }}:</span>
            <StatusBadge
              :label="testResult.health.ok ? t('rankingModels.endpointsTable.healthy') : t('rankingModels.endpointsTable.unhealthy')"
              :tone="testResult.health.ok ? 'success' : 'danger'"
            />
            <span>{{ testResult.health.latency_ms }} ms</span>
            <span>{{ t("rankingModels.deployWizard.scoreTest") }}:</span>
            <StatusBadge
              :label="testResult.score_test.ok ? t('rankingModels.endpointsTable.healthy') : t('rankingModels.endpointsTable.unhealthy')"
              :tone="testResult.score_test.ok ? 'success' : 'danger'"
            />
            <StatusBadge
              :label="testResult.score_test.sub_scores_present ? t('rankingModels.deployWizard.subScoresYes') : t('rankingModels.deployWizard.subScoresNo')"
              tone="info"
            />
          </div>
          <p v-if="testResult.health.error || testResult.score_test.error" class="sl-muted">
            {{ testResult.score_test.error || testResult.health.error }}
          </p>
        </div>
      </div>
    </div>

    <template #footer>
      <ElButton @click="emit('update:modelValue', false)">
        {{ t("rankingModels.actions.close") }}
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.snippet-block {
  margin-top: 12px;
}
.snippet-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 6px;
}
.snippet-code {
  margin: 0;
  padding: 12px;
  border-radius: 6px;
  background: var(--surface-muted);
  border: 1px solid var(--border);
  font-family: var(--font-mono);
  font-size: 12px;
  max-height: 220px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}
.probe-box {
  padding-top: 12px;
  border-top: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.probe-result {
  font-size: 13px;
}
</style>
