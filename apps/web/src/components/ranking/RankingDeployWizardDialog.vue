<script setup lang="ts">
import {
  ElAlert,
  ElButton,
  ElDialog,
  ElInput,
  ElMessage,
  ElRadioButton,
  ElRadioGroup,
  ElTabPane,
  ElTabs,
} from "element-plus";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { copyTextToClipboard } from "../../utils/clipboard";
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
const probeQuery = ref("");
const runtime = ref<"cpu" | "gpu">("cpu");
const testing = ref(false);
const testResult = ref<RankingEndpointTestResponse | null>(null);

const SDK_TEMPLATE = [
  "from verqua_ranker_sdk import BaseRanker, ScoreRequest",
  "",
  "",
  "class MyDeepFMRanker(BaseRanker):",
  "    def __init__(self, model_path: str = \"deepfm.pt\"):",
  "        super().__init__()",
  "        self.model = load_torchscript_model(model_path)",
  "        self.model.eval()",
  "",
  "    def score(self, request: ScoreRequest):",
  "        # request.query, request.candidates[i].base_score / attributes",
  "        batch = build_feature_batch(request.query, request.candidates)",
  "        with torch.no_grad():",
  "            ctr, cvr = self.model(batch)",
  "        order = []",
  "        for i, candidate in enumerate(request.candidates):",
  "            p_ctr = float(ctr[i])",
  "            p_cvr = float(cvr[i])",
  "            final = candidate.base_score * 0.4 + p_ctr * 8 + p_cvr * 4",
  "            order.append({",
  "                \"item_id\": candidate.item_id,",
  "                \"score\": round(final, 4),",
  "                \"sub_scores\": {\"ctr\": p_ctr, \"cvr\": p_cvr},",
  "            })",
  "        return {\"model_version\": \"deepfm-v1\", \"order\": order}",
  "",
  "",
  "if __name__ == \"__main__\":",
  "    MyDeepFMRanker().serve(port=8080)",
].join("\n");

const runtimeImage = computed(() =>
  runtime.value === "gpu" ? "verqua-ranker:gpu" : "verqua-ranker:cpu",
);
function withRuntime(text: string | undefined): string {
  return (text ?? "").replace(/verqua-ranker:(cpu|gpu)/gu, runtimeImage.value);
}
const dockerRunText = computed(() => withRuntime(snippets.value?.docker_run));
const dockerComposeText = computed(() => withRuntime(snippets.value?.docker_compose));
const k8sText = computed(() => withRuntime(snippets.value?.k8s_yaml));

watch(
  () => [props.modelValue, props.endpoint?.id] as const,
  async ([open, id]) => {
    if (!open || !id) return;
    testResult.value = null;
    runtime.value = "cpu";
    probeQuery.value = t("rankingModels.deployWizard.defaultProbeQuery");
    try {
      const res = await rankingApi.getDeploySnippets(id);
      snippets.value = res.snippets;
    } catch {
      snippets.value = null;
    }
  },
  { immediate: true },
);

async function copyText(text: string) {
  const ok = await copyTextToClipboard(text);
  if (ok) {
    ElMessage.success(t("rankingModels.actions.copied"));
  } else {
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
          <div class="runtime-row">
            <span class="sl-field__label">{{ t("rankingModels.deployWizard.runtimeLabel") }}</span>
            <ElRadioGroup v-model="runtime" size="small" data-test="deploy-runtime-toggle">
              <ElRadioButton value="cpu">{{ t("rankingModels.deployWizard.runtimeCpu") }}</ElRadioButton>
              <ElRadioButton value="gpu">{{ t("rankingModels.deployWizard.runtimeGpu") }}</ElRadioButton>
            </ElRadioGroup>
          </div>
          <div class="snippet-block">
            <div class="snippet-header">
              <strong>{{ t("rankingModels.deployWizard.dockerRunTitle") }}</strong>
              <ElButton size="small" @click="copyText(dockerRunText ?? '')">
                {{ t("rankingModels.actions.copy") }}
              </ElButton>
            </div>
            <pre class="snippet-code">{{ dockerRunText }}</pre>
          </div>
          <div class="snippet-block">
            <div class="snippet-header">
              <strong>{{ t("rankingModels.deployWizard.dockerComposeTitle") }}</strong>
              <ElButton size="small" @click="copyText(dockerComposeText ?? '')">
                {{ t("rankingModels.actions.copy") }}
              </ElButton>
            </div>
            <pre class="snippet-code">{{ dockerComposeText }}</pre>
          </div>
        </ElTabPane>

        <ElTabPane :label="t('rankingModels.deployWizard.tabK8s')" name="k8s">
          <div class="runtime-row">
            <span class="sl-field__label">{{ t("rankingModels.deployWizard.runtimeLabel") }}</span>
            <ElRadioGroup v-model="runtime" size="small" data-test="deploy-k8s-runtime-toggle">
              <ElRadioButton value="cpu">{{ t("rankingModels.deployWizard.runtimeCpu") }}</ElRadioButton>
              <ElRadioButton value="gpu">{{ t("rankingModels.deployWizard.runtimeGpu") }}</ElRadioButton>
            </ElRadioGroup>
          </div>
          <div class="snippet-block">
            <div class="snippet-header">
              <strong>{{ t("rankingModels.deployWizard.k8sTitle") }}</strong>
              <ElButton size="small" @click="copyText(k8sText ?? '')">
                {{ t("rankingModels.actions.copy") }}
              </ElButton>
            </div>
            <pre class="snippet-code">{{ k8sText }}</pre>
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
          <details class="snippet-block sdk-disclosure" data-test="deploy-sdk-template">
            <summary><strong>{{ t("rankingModels.deployWizard.sdkTemplateTitle") }}</strong></summary>
            <p class="sl-field__hint">{{ t("rankingModels.deployWizard.sdkTemplateHint") }}</p>
            <div class="snippet-header">
              <code class="sdk-package">verqua-ranker-sdk</code>
              <ElButton
                size="small"
                data-test="deploy-sdk-copy"
                @click="copyText(SDK_TEMPLATE)"
              >
                {{ t("rankingModels.actions.copy") }}
              </ElButton>
            </div>
            <pre class="snippet-code">{{ SDK_TEMPLATE }}</pre>
          </details>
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
  border: 1px solid var(--line);
  font-family: var(--font-mono);
  font-size: 12px;
  max-height: 220px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}
.probe-box {
  padding-top: 12px;
  border-top: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.probe-result {
  font-size: 13px;
}
.runtime-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 12px;
}
.sdk-disclosure summary {
  cursor: pointer;
}
.sdk-package {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-muted);
}
</style>
