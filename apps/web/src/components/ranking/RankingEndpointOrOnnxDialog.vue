<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElInput,
  ElInputNumber,
  ElMessage,
  ElOption,
  ElSelect,
  ElSwitch,
  ElTabPane,
  ElTabs,
} from "element-plus";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  rankingApi,
  type RankingEndpoint,
  type RankingModel,
  type RankingModelVersion,
  type RankingProviderMode,
  type RankingStageKind,
} from "../../api/ranking";
import { platformApi } from "../../api/client";
import AdvancedJsonDisclosure from "../../ui-kit/AdvancedJsonDisclosure.vue";

const props = defineProps<{
  modelValue: boolean;
  projectId: string;
  editingEndpoint?: RankingEndpoint | null;
  initialTab?: "endpoint" | "onnx";
  initialModelId?: string;
}>();

const emit = defineEmits<{
  (event: "update:modelValue", value: boolean): void;
  (event: "saved"): void;
}>();

const { t } = useI18n();

const activeTab = ref<"endpoint" | "onnx">("endpoint");
const saving = ref(false);

// Endpoint form
const epName = ref("");
const epSlug = ref("");
const epStageKind = ref<RankingStageKind>("rank");
const epProviderMode = ref<RankingProviderMode>("external_http");
const epUrl = ref("");
const epAuthHeader = ref("");
const epTimeoutMs = ref(150);
const epFailurePolicy = ref<"fail_open" | "required">("fail_open");
const epFeaturesText = ref("sales_30d,ctr_7d,cvr_7d,price");
const epSupportsPersonalization = ref(false);
const epProfileFieldsText = ref("");
const epTransformJson = ref("{}");
const epBoundModelId = ref("");
const epBoundVersionId = ref("");
const models = ref<RankingModel[]>([]);
const boundModelVersions = ref<RankingModelVersion[]>([]);

// ONNX upload form
const modelName = ref("");
const modelFramework = ref("onnx");
const artifactFormat = ref("onnx");
const artifactUri = ref("");
const featureSchemaText = ref("");
const artifactBase64 = ref("");
const artifactFileName = ref("");

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return;
    if (props.editingEndpoint) {
      activeTab.value = "endpoint";
      const ep = props.editingEndpoint;
      epName.value = ep.name;
      epSlug.value = ep.slug;
      epStageKind.value = ep.stage_kind;
      epProviderMode.value = ep.provider_mode;
      epUrl.value = ep.endpoint_url;
      epAuthHeader.value = "";
      epTimeoutMs.value = ep.timeout_ms;
      epFailurePolicy.value = ep.failure_policy;
      epFeaturesText.value = ep.feature_fields.join(",");
      epSupportsPersonalization.value = ep.supports_personalization === true;
      epProfileFieldsText.value = (ep.profile_fields ?? []).join(",");
      epTransformJson.value = JSON.stringify(ep.transform_config ?? {}, null, 2);
      epBoundModelId.value = ep.bound_model_id ?? "";
      epBoundVersionId.value = ep.bound_version_id ?? "";
      void loadModels(epBoundModelId.value);
    } else {
      activeTab.value = props.initialTab ?? "endpoint";
      epName.value = "";
      epSlug.value = "";
      epStageKind.value = "rank";
      epProviderMode.value = "external_http";
      epUrl.value = "";
      epAuthHeader.value = "";
      epTimeoutMs.value = 150;
      epFailurePolicy.value = "fail_open";
      epFeaturesText.value = "sales_30d,ctr_7d,cvr_7d,price";
      epSupportsPersonalization.value = false;
      epProfileFieldsText.value = "";
      epTransformJson.value = "{}";
      epBoundModelId.value = props.initialModelId ?? "";
      epBoundVersionId.value = "";
      boundModelVersions.value = [];
      if (props.projectId) {
        void loadModels(epBoundModelId.value);
        void prefillFeaturesFromConnectorSchema(props.projectId);
      }
      modelName.value = "";
      modelFramework.value = "onnx";
      artifactFormat.value = "onnx";
      artifactUri.value = "";
      featureSchemaText.value = "";
      artifactBase64.value = "";
      artifactFileName.value = "";
    }
  },
  { immediate: true },
);

async function prefillFeaturesFromConnectorSchema(projectId: string) {
  try {
    const schema = await platformApi.getProjectConnectorSchema(projectId);
    const eligible = (schema.feature_eligible_fields ?? [])
      .map((field) => field.logical_name?.trim())
      .filter((name): name is string => Boolean(name));
    if (eligible.length > 0 && !props.editingEndpoint) {
      epFeaturesText.value = [...new Set(eligible)].join(",");
    }
  } catch {
    // Keep default feature list when schema endpoint is unavailable.
  }
}

async function loadModels(preferredModelId: string) {
  if (!props.projectId) {
    models.value = [];
    return;
  }
  try {
    models.value = await rankingApi.listModels(props.projectId);
  } catch {
    models.value = [];
  }
  if (preferredModelId) {
    await loadBoundModelVersions(preferredModelId);
  } else {
    boundModelVersions.value = [];
  }
}

async function loadBoundModelVersions(modelId: string) {
  if (!modelId) {
    boundModelVersions.value = [];
    return;
  }
  try {
    const detail = await rankingApi.getModelDetail(modelId);
    boundModelVersions.value = detail.versions;
    if (
      epBoundVersionId.value &&
      !detail.versions.some((version) => version.id === epBoundVersionId.value)
    ) {
      epBoundVersionId.value = "";
    }
  } catch {
    boundModelVersions.value = [];
  }
}

function onBoundModelChange(value: unknown) {
  const next = typeof value === "string" ? value : "";
  epBoundModelId.value = next;
  epBoundVersionId.value = "";
  void loadBoundModelVersions(next);
}

const boundModelActiveVersionId = computed(
  () => models.value.find((model) => model.id === epBoundModelId.value)?.active_version_id ?? null,
);

function activeVersionLabel(): string {
  const activeId = boundModelActiveVersionId.value;
  const active = boundModelVersions.value.find((version) => version.id === activeId);
  return active?.version ?? "latest";
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  artifactFileName.value = file.name;
  const reader = new FileReader();
  reader.onload = () => {
    const result = typeof reader.result === "string" ? reader.result : "";
    const comma = result.indexOf(",");
    artifactBase64.value = comma >= 0 ? result.slice(comma + 1) : result;
  };
  reader.readAsDataURL(file);
}

async function submitEndpoint() {
  if (!epName.value.trim()) {
    ElMessage.warning(t("rankingModels.registerDialog.nameRequired"));
    return;
  }
  if (!/^https?:\/\//iu.test(epUrl.value.trim())) {
    ElMessage.warning(t("rankingModels.registerDialog.urlRequired"));
    return;
  }
  let transform: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(epTransformJson.value || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      transform = parsed as Record<string, unknown>;
    }
  } catch {
    ElMessage.error(t("rankingModels.registerDialog.saveFailed"));
    return;
  }

  saving.value = true;
  try {
    const features = epFeaturesText.value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (props.editingEndpoint) {
      await rankingApi.updateEndpoint(props.editingEndpoint.id, {
        name: epName.value.trim(),
        stage_kind: epStageKind.value,
        provider_mode: epProviderMode.value,
        endpoint_url: epUrl.value.trim(),
        ...(epAuthHeader.value.trim() ? { auth_header: epAuthHeader.value.trim() } : {}),
        timeout_ms: epTimeoutMs.value,
        failure_policy: epFailurePolicy.value,
        feature_fields: features,
        supports_personalization: epSupportsPersonalization.value,
        profile_fields: epProfileFieldsText.value.split(",").map((s) => s.trim()).filter(Boolean),
        transform_config: transform,
        bound_model_id: epBoundModelId.value || null,
        bound_version_id: epBoundVersionId.value || null,
      });
    } else {
      await rankingApi.createEndpoint(props.projectId, {
        name: epName.value.trim(),
        ...(epSlug.value.trim() ? { slug: epSlug.value.trim() } : {}),
        stage_kind: epStageKind.value,
        provider_mode: epProviderMode.value,
        endpoint_url: epUrl.value.trim(),
        ...(epAuthHeader.value.trim() ? { auth_header: epAuthHeader.value.trim() } : {}),
        timeout_ms: epTimeoutMs.value,
        failure_policy: epFailurePolicy.value,
        feature_fields: features,
        supports_personalization: epSupportsPersonalization.value,
        profile_fields: epProfileFieldsText.value.split(",").map((s) => s.trim()).filter(Boolean),
        transform_config: transform,
        bound_model_id: epBoundModelId.value || null,
        bound_version_id: epBoundVersionId.value || null,
      });
    }
    ElMessage.success(t("rankingModels.registerDialog.endpointSaved"));
    emit("saved");
    emit("update:modelValue", false);
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t("rankingModels.registerDialog.saveFailed"));
  } finally {
    saving.value = false;
  }
}

async function submitOnnx() {
  if (!modelName.value.trim()) {
    ElMessage.warning(t("rankingModels.registerDialog.nameRequired"));
    return;
  }
  saving.value = true;
  try {
    const model = await rankingApi.createModel(props.projectId, {
      name: modelName.value.trim(),
      source_type: "byo_artifact",
      framework: modelFramework.value,
    });
    const schema = featureSchemaText.value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((name) => ({ name }));
    await rankingApi.uploadVersion(model.id, {
      artifact_format: artifactFormat.value,
      ...(artifactBase64.value ? { artifact_base64: artifactBase64.value } : {}),
      ...(artifactUri.value.trim() ? { artifact_uri: artifactUri.value.trim() } : {}),
      feature_schema: schema,
      set_active: true,
    });
    ElMessage.success(t("rankingModels.registerDialog.onnxUploaded"));
    emit("saved");
    emit("update:modelValue", false);
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t("rankingModels.registerDialog.saveFailed"));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog
    :model-value="modelValue"
    :title="t('rankingModels.registerDialog.title')"
    width="640px"
    align-center
    destroy-on-close
    data-test="ranking-register-dialog"
    @update:model-value="(val) => emit('update:modelValue', Boolean(val))"
  >
    <ElTabs v-model="activeTab">
      <ElTabPane :label="t('rankingModels.registerDialog.tabEndpoint')" name="endpoint">
        <div class="form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rankingModels.registerDialog.endpointName") }}</span>
            <ElInput v-model="epName" data-test="endpoint-name-input" />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rankingModels.registerDialog.endpointSlug") }}</span>
            <ElInput v-model="epSlug" :disabled="Boolean(editingEndpoint)" data-test="endpoint-slug-input" />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rankingModels.registerDialog.stageKind") }}</span>
            <ElSelect :placeholder="t('common.ph.stageKind')" v-model="epStageKind" data-test="endpoint-stage-select">
              <ElOption value="rank" label="rank" />
              <ElOption value="rerank" label="rerank" />
            </ElSelect>
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rankingModels.registerDialog.providerMode") }}</span>
            <ElSelect :placeholder="t('common.ph.providerMode')" v-model="epProviderMode" data-test="endpoint-mode-select">
              <ElOption value="verqua_ranker" :label="t('rankingModels.modes.verqua_ranker')" />
              <ElOption value="external_http" :label="t('rankingModels.modes.external_http')" />
              <ElOption value="triton_v2" :label="t('rankingModels.modes.triton_v2')" />
              <ElOption value="cohere_compatible" :label="t('rankingModels.modes.cohere_compatible')" />
            </ElSelect>
          </label>
        </div>

        <div class="form-grid form-row">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rankingModels.registerDialog.boundModelLabel") }}</span>
            <ElSelect
              :placeholder="t('common.ph.boundModel')"
              :model-value="epBoundModelId"
              clearable
              filterable
              style="width: 100%"
              data-test="endpoint-bound-model-select"
              @update:model-value="onBoundModelChange"
            >
              <ElOption value="" :label="t('rankingModels.registerDialog.unboundModelOption')" />
              <ElOption
                v-for="model in models"
                :key="model.id"
                :label="`${model.name} (${model.slug})`"
                :value="model.id"
              />
            </ElSelect>
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rankingModels.registerDialog.boundVersionLabel") }}</span>
            <ElSelect
              :placeholder="t('common.ph.boundVersion')"
              v-model="epBoundVersionId"
              :disabled="!epBoundModelId"
              style="width: 100%"
              data-test="endpoint-bound-version-select"
            >
              <ElOption
                value=""
                :label="
                  t('rankingModels.registerDialog.followActiveVersion', {
                    version: activeVersionLabel(),
                  })
                "
              />
              <ElOption
                v-for="version in boundModelVersions"
                :key="version.id"
                :label="`${version.version} · ${version.artifact_format}${version.id === boundModelActiveVersionId ? ` · ${t('rankingModels.detail.activeVersionBadge')}` : ''}`"
                :value="version.id"
              />
            </ElSelect>
          </label>
        </div>

        <label class="sl-field form-row">
          <span class="sl-field__label">{{ t("rankingModels.registerDialog.endpointUrl") }}</span>
          <ElInput v-model="epUrl" placeholder="https://ranker.internal/v1/score" data-test="endpoint-url-input" />
        </label>

        <div class="form-grid form-row">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rankingModels.registerDialog.timeoutMs") }}</span>
            <ElInputNumber v-model="epTimeoutMs" :min="10" :max="10000" :step="10" />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rankingModels.registerDialog.failurePolicy") }}</span>
            <ElSelect :placeholder="t('common.ph.failurePolicy')" v-model="epFailurePolicy">
              <ElOption value="fail_open" :label="t('rankingModels.endpointsTable.failOpen')" />
              <ElOption value="required" :label="t('rankingModels.endpointsTable.required')" />
            </ElSelect>
          </label>
        </div>

        <label class="sl-field form-row">
          <span class="sl-field__label">{{ t("rankingModels.registerDialog.authHeader") }}</span>
          <ElInput
            v-model="epAuthHeader"
            type="password"
            show-password
            :placeholder="t('rankingModels.registerDialog.authHeaderPlaceholder')"
          />
        </label>

        <label class="sl-field form-row">
          <span class="sl-field__label">{{ t("rankingModels.registerDialog.featureFields") }}</span>
          <ElInput
            v-model="epFeaturesText"
            :placeholder="t('rankingModels.registerDialog.featureFieldsPlaceholder')"
          />
        </label>

        <div class="sl-field form-row" data-test="endpoint-personalization-field">
          <span class="sl-field__label">{{ t("rankingModels.registerDialog.supportsPersonalization") }}</span>
          <div class="sl-inline sl-wrap">
            <ElSwitch v-model="epSupportsPersonalization" data-test="endpoint-supports-personalization-switch" />
            <span class="sl-field__hint">{{ t("rankingModels.registerDialog.supportsPersonalizationHint") }}</span>
          </div>
        </div>

        <label v-if="epSupportsPersonalization" class="sl-field form-row">
          <span class="sl-field__label">{{ t("rankingModels.registerDialog.profileFields") }}</span>
          <ElInput
            v-model="epProfileFieldsText"
            :placeholder="t('rankingModels.registerDialog.profileFieldsPlaceholder')"
            data-test="endpoint-profile-fields-input"
          />
        </label>

        <div class="form-row">
          <AdvancedJsonDisclosure :title="t('rankingModels.registerDialog.advancedTransform')">
            <ElInput v-model="epTransformJson" type="textarea" :rows="4" />
          </AdvancedJsonDisclosure>
        </div>
      </ElTabPane>

      <ElTabPane
        v-if="!editingEndpoint"
        :label="t('rankingModels.registerDialog.tabOnnx')"
        name="onnx"
      >
        <div class="form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rankingModels.registerDialog.modelName") }}</span>
            <ElInput v-model="modelName" data-test="onnx-model-name-input" />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rankingModels.registerDialog.modelFramework") }}</span>
            <ElSelect :placeholder="t('common.ph.framework')" v-model="modelFramework">
              <ElOption value="onnx" label="ONNX" />
              <ElOption value="pytorch" label="PyTorch (ONNX)" />
              <ElOption value="tensorflow" label="TensorFlow (ONNX)" />
              <ElOption value="lightgbm" label="LightGBM" />
              <ElOption value="catboost" label="CatBoost" />
              <ElOption value="xgboost" label="XGBoost" />
            </ElSelect>
          </label>
        </div>

        <label class="sl-field form-row">
          <span class="sl-field__label">{{ t("rankingModels.registerDialog.artifactFormat") }}</span>
          <ElSelect :placeholder="t('common.ph.artifactFormat')" v-model="artifactFormat">
            <ElOption value="onnx" label="ONNX (.onnx)" />
            <ElOption value="lightgbm_txt" label="LightGBM (.txt)" />
            <ElOption value="catboost_cbm" label="CatBoost (.cbm)" />
            <ElOption value="xgboost_json" label="XGBoost (.json)" />
          </ElSelect>
        </label>

        <label class="sl-field form-row">
          <span class="sl-field__label">{{ t("rankingModels.registerDialog.artifactFile") }}</span>
          <input type="file" accept=".onnx,.txt,.cbm,.json" @change="onFileChange" />
          <span v-if="artifactFileName" class="sl-muted">{{ artifactFileName }}</span>
        </label>

        <label class="sl-field form-row">
          <span class="sl-field__label">{{ t("rankingModels.registerDialog.artifactUri") }}</span>
          <ElInput v-model="artifactUri" placeholder="s3://models/ranker-v1.onnx" />
        </label>

        <label class="sl-field form-row">
          <span class="sl-field__label">{{ t("rankingModels.registerDialog.featureSchema") }}</span>
          <ElInput v-model="featureSchemaText" placeholder="base_score,ctr_7d,cvr_7d,price" />
        </label>
      </ElTabPane>
    </ElTabs>

    <template #footer>
      <div class="sl-inline">
        <ElButton @click="emit('update:modelValue', false)">
          {{ t("rankingModels.actions.close") }}
        </ElButton>
        <ElButton
          v-if="activeTab === 'endpoint'"
          type="primary"
          :loading="saving"
          data-test="save-endpoint-btn"
          @click="submitEndpoint"
        >
          {{ t("rankingModels.actions.saveEndpoint") }}
        </ElButton>
        <ElButton
          v-else
          type="primary"
          :loading="saving"
          data-test="upload-onnx-btn"
          @click="submitOnnx"
        >
          {{ t("rankingModels.actions.submitUpload") }}
        </ElButton>
      </div>
    </template>
  </ElDialog>
</template>

<style scoped>
.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.form-row {
  margin-top: 12px;
}
</style>
