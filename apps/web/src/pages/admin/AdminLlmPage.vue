<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  ElButton,
  ElDialog,
  ElDropdownItem,
  ElForm,
  ElFormItem,
  ElInput,
  ElMessage,
  ElMessageBox,
  ElOption,
  ElSelect,
  ElSwitch,
  ElTable,
  ElTableColumn,
  ElTag,
} from "element-plus";
import {
  platformApi,
  type LlmProvider,
  type LlmProviderTestResult,
} from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import RowActionsMenu from "../../ui-kit/RowActionsMenu.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import { formatTime } from "../../utils/format";
import { hasUsableDefaultLlm } from "../../utils/llm";
import { LLM_PROVIDER_PRESETS } from "./llmProviderPresets";

const { t } = useI18n();
const LLM_KINDS: LlmProvider["kind"][] = ["openai_compatible", "workers_ai"];

const state = useAsyncData(() => platformApi.listLlmProviders(), [] as LlmProvider[]);
const dialogVisible = ref(false);
const editingId = ref<string | null>(null);
const saving = ref(false);
const testingId = ref("");
const formError = ref("");
const presetId = ref("");
const form = reactive({
  name: "",
  kind: "openai_compatible" as LlmProvider["kind"],
  model: "",
  base_url: "",
  api_key: "",
  is_default: false,
});

const dialogTitle = computed(() =>
  editingId.value ? t("admin.llm.editTitle") : t("admin.llm.createTitle"),
);

function kindLabel(kind: LlmProvider["kind"]): string {
  return kind === "workers_ai"
    ? t("admin.llm.kindWorkers")
    : t("admin.llm.kindOpenai");
}

function applyPreset(value: unknown) {
  const id = typeof value === "string" ? value : "";
  presetId.value = id;
  const preset = LLM_PROVIDER_PRESETS.find((item) => item.id === id);
  if (!preset) return;
  form.name = t(preset.nameKey);
  form.kind = preset.kind;
  form.base_url = preset.baseUrl;
  form.model = preset.model;
  formError.value = "";
}

function shouldDefaultNewProvider(): boolean {
  return state.loaded.value && !hasUsableDefaultLlm(state.data.value);
}

function openCreate() {
  editingId.value = null;
  presetId.value = "";
  form.name = "";
  form.kind = "openai_compatible";
  form.model = "";
  form.base_url = "";
  form.api_key = "";
  form.is_default = shouldDefaultNewProvider();
  formError.value = "";
  dialogVisible.value = true;
}

function openEdit(value: unknown) {
  const item = value as LlmProvider;
  editingId.value = item.id;
  presetId.value = "";
  form.name = item.name;
  form.kind = item.kind;
  form.model = item.model;
  form.base_url = item.base_url ?? "";
  form.api_key = "";
  form.is_default = item.is_default || shouldDefaultNewProvider();
  formError.value = "";
  dialogVisible.value = true;
}

async function save() {
  formError.value = "";
  if (!form.name.trim()) {
    formError.value = t("admin.llm.nameRequired");
    return;
  }
  if (!form.model.trim()) {
    formError.value = t("admin.llm.modelRequired");
    return;
  }
  saving.value = true;
  const baseUrl = form.base_url.trim() || null;
  const apiKey = form.api_key.trim();
  try {
    if (editingId.value) {
      await platformApi.updateLlmProvider(editingId.value, {
        name: form.name.trim(),
        kind: form.kind,
        model: form.model.trim(),
        base_url: baseUrl,
        is_default: form.is_default,
        ...(apiKey ? { api_key: apiKey } : {}),
      });
      ElMessage.success(t("admin.llm.updateSucceeded"));
    } else {
      await platformApi.createLlmProvider({
        name: form.name.trim(),
        kind: form.kind,
        model: form.model.trim(),
        base_url: baseUrl,
        api_key: apiKey ? apiKey : null,
        is_default: form.is_default,
      });
      ElMessage.success(t("admin.llm.createSucceeded"));
    }
    dialogVisible.value = false;
    await state.run();
  } catch {
    formError.value = t("admin.llm.saveFailed");
  } finally {
    saving.value = false;
  }
}

function testErrorReason(result: LlmProviderTestResult): string {
  if (result.status === 401 || result.status === 403 || result.error === "invalid_api_key") {
    return t("admin.llm.testErrorInvalidKey");
  }
  if (result.status === 404 || result.error === "model_not_found") {
    return t("admin.llm.testErrorModelNotFound");
  }
  if (result.error === "timeout") return t("admin.llm.testErrorTimeout");
  if (result.error === "invalid_config") return t("admin.llm.testErrorInvalidConfig");
  if (result.error === "rate_limited") return t("admin.llm.testErrorRateLimited");
  if (result.error === "binding_not_configured") {
    return t("admin.llm.testErrorBindingMissing");
  }
  if (result.status) return t("admin.llm.testErrorUpstreamStatus", { status: result.status });
  if (result.error) return t("admin.llm.testErrorGeneric", { reason: result.error });
  return t("admin.llm.testErrorUnknown");
}

async function testProvider(id: string) {
  testingId.value = id;
  try {
    const result = await platformApi.testLlmProvider(id);
    if (result.ok) {
      ElMessage.success(t("admin.llm.testOkLatency", { ms: result.latency_ms }));
    } else {
      ElMessage.error(
        t("admin.llm.testFailedReason", { reason: testErrorReason(result) }),
      );
    }
  } catch {
    ElMessage.error(t("admin.llm.testFailed"));
  } finally {
    testingId.value = "";
  }
}

async function removeProvider(value: unknown) {
  const item = value as LlmProvider;
  try {
    await ElMessageBox.confirm(
      t("admin.llm.deleteConfirmMessage", { name: item.name }),
      t("admin.llm.deleteConfirmTitle"),
      {
        confirmButtonText: t("common.confirm"),
        cancelButtonText: t("common.cancel"),
        type: "warning",
      },
    );
  } catch {
    return;
  }
  try {
    await platformApi.deleteLlmProvider(item.id);
    ElMessage.success(t("admin.llm.deleted"));
    await state.run();
  } catch {
    ElMessage.error(t("admin.llm.deleteFailed"));
  }
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="admin-llm-page">
    <PageHeader
      :eyebrow="t('nav.top.admin')"
      :title="t('admin.llm.title')"
      :subtitle="t('admin.llm.subtitle')"
    >
      <template #actions>
        <ElButton type="primary" data-test="llm-create" @click="openCreate">
          {{ t("admin.llm.createAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('admin.llm.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <ElTable
      v-else
      :data="state.data.value"
      :empty-text="t('common.empty')"
      data-test="admin-llm-table"
      style="width: 100%"
    >
      <ElTableColumn :label="t('admin.llm.colName')" prop="name" min-width="150" />
      <ElTableColumn :label="t('admin.llm.colKind')" min-width="150">
        <template #default="{ row }">
          <ElTag type="info" effect="plain">{{ kindLabel(row.kind) }}</ElTag>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('admin.llm.colModel')" prop="model" min-width="150" />
      <ElTableColumn :label="t('admin.llm.colBaseUrl')" min-width="200">
        <template #default="{ row }">
          <span class="length-chip" style="font-family: var(--font-mono); font-size: 12px">
            {{ row.base_url || "—" }}
          </span>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('admin.llm.colApiKey')" width="120">
        <template #default="{ row }">
          <StatusBadge
            :label="
              row.has_api_key ? t('admin.llm.apiKeyConfigured') : t('admin.llm.apiKeyMissing')
            "
            :tone="row.has_api_key ? 'success' : 'warning'"
          />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('admin.llm.colDefault')" width="110">
        <template #default="{ row }">
          <StatusBadge v-if="row.is_default" :label="t('admin.llm.defaultTag')" tone="success" />
          <span v-else>—</span>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('common.createdAt')" width="180">
        <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('common.actions')" width="280">
        <template #default="{ row }">
          <div class="sl-table-actions">
            <ElButton
              size="small"
              :loading="testingId === row.id"
              :data-test="`llm-test-${row.id}`"
              @click="testProvider(String(row.id))"
            >
              {{
                testingId === row.id
                  ? t("common.testing")
                  : t("admin.llm.testAction")
              }}
            </ElButton>
            <ElButton size="small" :data-test="`llm-edit-${row.id}`" @click="openEdit(row)">
              {{ t("admin.llm.editAction") }}
            </ElButton>
            <RowActionsMenu :test-id="`llm-more-${row.id}`">
              <ElDropdownItem
                class="is-danger"
                :data-test="`llm-delete-${row.id}`"
                @click="removeProvider(row)"
              >
                {{ t("admin.llm.deleteAction") }}
              </ElDropdownItem>
            </RowActionsMenu>
          </div>
        </template>
      </ElTableColumn>
      <template #empty>
        <EmptyState :title="t('admin.llm.empty')" :description="t('admin.llm.emptyHint')" />
      </template>
    </ElTable>

    <ElDialog
      v-model="dialogVisible"
      :title="dialogTitle"
      width="560px"
      :close-on-click-modal="false"
      data-test="llm-dialog"
    >
      <ElForm label-position="top">
        <ElFormItem v-if="!editingId" :label="t('admin.llm.formPreset')">
          <div class="sl-stack" style="gap: 4px; width: 100%">
            <ElSelect
              v-model="presetId"
              clearable
              style="width: 100%"
              :placeholder="t('admin.llm.formPresetPlaceholder')"
              data-test="llm-form-preset"
              @change="applyPreset"
            >
              <ElOption
                v-for="preset in LLM_PROVIDER_PRESETS"
                :key="preset.id"
                :label="t(preset.labelKey)"
                :value="preset.id"
              />
            </ElSelect>
            <span class="sl-field__hint">{{ t("admin.llm.formPresetHint") }}</span>
          </div>
        </ElFormItem>
        <ElFormItem :label="t('admin.llm.formName')">
          <ElInput
            v-model="form.name"
            :placeholder="t('admin.llm.formNamePlaceholder')"
            data-test="llm-form-name"
          />
        </ElFormItem>
        <ElFormItem :label="t('admin.llm.formKind')">
          <ElSelect :placeholder="t('common.ph.llmKind')" v-model="form.kind" style="width: 100%" data-test="llm-form-kind">
            <ElOption
              v-for="kind in LLM_KINDS"
              :key="kind"
              :label="kindLabel(kind)"
              :value="kind"
            />
          </ElSelect>
        </ElFormItem>
        <ElFormItem :label="t('admin.llm.formModel')">
          <ElInput
            v-model="form.model"
            :placeholder="t('admin.llm.formModelPlaceholder')"
            data-test="llm-form-model"
          />
        </ElFormItem>
        <ElFormItem :label="t('admin.llm.formBaseUrl')">
          <ElInput
            v-model="form.base_url"
            :placeholder="t('admin.llm.formBaseUrlPlaceholder')"
            data-test="llm-form-base-url"
          />
        </ElFormItem>
        <ElFormItem :label="t('admin.llm.formApiKey')">
          <ElInput
            v-model="form.api_key"
            type="password"
            show-password
            :placeholder="
              editingId
                ? t('admin.llm.formApiKeyEditPlaceholder')
                : t('admin.llm.formApiKeyPlaceholder')
            "
            data-test="llm-form-api-key"
          />
        </ElFormItem>
        <ElFormItem :label="t('admin.llm.formDefault')">
          <ElSwitch v-model="form.is_default" data-test="llm-form-default" />
        </ElFormItem>
      </ElForm>
      <p v-if="formError" class="sl-form-error" role="alert" data-test="llm-form-error">
        {{ formError }}
      </p>
      <template #footer>
        <ElButton @click="dialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton type="primary" :loading="saving" data-test="llm-form-submit" @click="save">
          {{ saving ? t("common.saving") : t("common.save") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>
