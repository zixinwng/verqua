<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  ElButton,
  ElDialog,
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
import { platformApi, type Connector } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";

const { t } = useI18n();
const CONNECTOR_TYPES: Connector["type"][] = [
  "demo",
  "rest_json",
  "elasticsearch",
  "opensearch",
];

const state = useAsyncData(() => platformApi.listConnectors(), [] as Connector[]);
const testingId = ref("");
const dialogVisible = ref(false);
const editingId = ref<string | null>(null);
const saving = ref(false);
const formError = ref("");
const form = reactive({
  name: "",
  type: "demo" as Connector["type"],
  configText: "{}",
  secretsText: "",
  is_default: false,
});

const dialogTitle = computed(() =>
  editingId.value
    ? t("admin.connectors.editTitle")
    : t("admin.connectors.createTitle"),
);

function endpointSummary(value: unknown): string {
  const item = value as Connector;
  const config = item.config ?? {};
  for (const key of ["baseUrl", "base_url", "endpoint", "url", "hosts", "nodes"]) {
    const value = config[key];
    if (typeof value === "string" && value.trim() !== "") return value;
    if (Array.isArray(value) && value.length > 0) {
      return value
        .filter((entry): entry is string => typeof entry === "string")
        .join(", ");
    }
  }
  return "—";
}

function openCreate() {
  editingId.value = null;
  form.name = "";
  form.type = "demo";
  form.configText = JSON.stringify({ baseUrl: "http://127.0.0.1:7801" }, null, 2);
  form.secretsText = "";
  form.is_default = false;
  formError.value = "";
  dialogVisible.value = true;
}

function openEdit(value: unknown) {
  const item = value as Connector;
  editingId.value = item.id;
  form.name = item.name;
  form.type = item.type;
  form.configText = JSON.stringify(item.config ?? {}, null, 2);
  form.secretsText = "";
  form.is_default = item.is_default;
  formError.value = "";
  dialogVisible.value = true;
}

function parseConfig(): Record<string, unknown> | null {
  const raw = form.configText.trim();
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function parseSecrets(): string | Record<string, unknown> | null | undefined {
  const raw = form.secretsText.trim();
  if (!raw) return editingId.value ? undefined : null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "string") return parsed;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Plain text secrets are accepted by the API as well.
  }
  return raw;
}

async function save() {
  formError.value = "";
  if (!form.name.trim()) {
    formError.value = t("admin.connectors.nameRequired");
    return;
  }
  const config = parseConfig();
  if (!config) {
    formError.value = t("admin.connectors.configInvalid");
    return;
  }
  saving.value = true;
  try {
    const secrets = parseSecrets();
    if (editingId.value) {
      await platformApi.updateConnector(editingId.value, {
        name: form.name.trim(),
        type: form.type,
        config,
        is_default: form.is_default,
        ...(secrets === undefined ? {} : { secrets }),
      });
      ElMessage.success(t("admin.connectors.updateSucceeded"));
    } else {
      await platformApi.createConnector({
        name: form.name.trim(),
        type: form.type,
        config,
        is_default: form.is_default,
        ...(secrets === undefined ? {} : { secrets }),
      });
      ElMessage.success(t("admin.connectors.createSucceeded"));
    }
    dialogVisible.value = false;
    await state.run();
  } catch {
    formError.value = t("admin.connectors.saveFailed");
  } finally {
    saving.value = false;
  }
}

async function removeConnector(value: unknown) {
  const item = value as Connector;
  try {
    await ElMessageBox.confirm(
      t("admin.connectors.deleteConfirmMessage", { name: item.name }),
      t("admin.connectors.deleteConfirmTitle"),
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
    await platformApi.deleteConnector(item.id);
    ElMessage.success(t("admin.connectors.deleted"));
    await state.run();
  } catch {
    ElMessage.error(t("admin.connectors.deleteFailed"));
  }
}

async function testConnector(id: string) {
  testingId.value = id;
  const startedAt = Date.now();
  try {
    const result = await platformApi.testConnector(id);
    const elapsedMs = Math.max(0, Date.now() - startedAt);
    if (result.ok) {
      ElMessage.success(t("admin.connectors.testOkLatency", { ms: elapsedMs }));
    } else {
      const reason = result.error ?? result.message ?? (result.status ? String(result.status) : "");
      ElMessage.error(
        reason
          ? t("admin.connectors.testFailedReason", { reason, ms: elapsedMs })
          : t("admin.connectors.testFailedLatency", { ms: elapsedMs }),
      );
    }
  } catch {
    const elapsedMs = Math.max(0, Date.now() - startedAt);
    ElMessage.error(t("admin.connectors.testFailedLatency", { ms: elapsedMs }));
  } finally {
    testingId.value = "";
  }
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="admin-connectors-page">
    <PageHeader
      :eyebrow="t('admin.connectors.eyebrow')"
      :title="t('admin.connectors.title')"
      :subtitle="t('admin.connectors.subtitle')"
    >
      <template #actions>
        <ElButton type="primary" data-test="connector-create" @click="openCreate">
          {{ t("admin.connectors.createAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('admin.connectors.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <ElTable
      v-else
      :data="state.data.value"
      :empty-text="t('common.empty')"
      data-test="admin-connectors-table"
      style="width: 100%"
    >
      <ElTableColumn :label="t('admin.connectors.colName')" prop="name" min-width="160" />
      <ElTableColumn :label="t('admin.connectors.colType')" min-width="140">
        <template #default="{ row }">
          <ElTag type="info" effect="plain">{{ row.type }}</ElTag>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('admin.connectors.colEndpoint')" min-width="220">
        <template #default="{ row }">
          <span class="length-chip" style="font-family: var(--font-mono); font-size: 12px">
            {{ endpointSummary(row) }}
          </span>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('admin.connectors.colDefault')" width="110">
        <template #default="{ row }">
          <StatusBadge
            v-if="row.is_default"
            :label="t('admin.connectors.defaultTag')"
            tone="success"
          />
          <span v-else>—</span>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('admin.connectors.colActions')" width="300">
        <template #default="{ row }">
          <div class="sl-inline">
            <ElButton
              size="small"
              :loading="testingId === row.id"
              :data-test="`connector-test-${row.id}`"
              @click="testConnector(String(row.id))"
            >
              {{ testingId === row.id ? t("common.testing") : t("admin.connectors.testAction") }}
            </ElButton>
            <ElButton
              size="small"
              :data-test="`connector-edit-${row.id}`"
              @click="openEdit(row)"
            >
              {{ t("admin.connectors.editAction") }}
            </ElButton>
            <ElButton
              size="small"
              type="danger"
              plain
              :data-test="`connector-delete-${row.id}`"
              @click="removeConnector(row)"
            >
              {{ t("admin.connectors.deleteAction") }}
            </ElButton>
          </div>
        </template>
      </ElTableColumn>
      <template #empty>
        <EmptyState
          :title="t('admin.connectors.empty')"
          :description="t('admin.connectors.emptyHint')"
        />
      </template>
    </ElTable>

    <ElDialog
      v-model="dialogVisible"
      :title="dialogTitle"
      width="620px"
      :close-on-click-modal="false"
      data-test="connector-dialog"
    >
      <ElForm label-position="top">
        <ElFormItem :label="t('admin.connectors.formName')">
          <ElInput
            v-model="form.name"
            :placeholder="t('admin.connectors.formNamePlaceholder')"
            data-test="connector-form-name"
          />
        </ElFormItem>
        <ElFormItem :label="t('admin.connectors.formType')">
          <ElSelect v-model="form.type" style="width: 100%" data-test="connector-form-type">
            <ElOption
              v-for="type in CONNECTOR_TYPES"
              :key="type"
              :label="type"
              :value="type"
            />
          </ElSelect>
        </ElFormItem>
        <ElFormItem :label="t('admin.connectors.formConfig')">
          <ElInput
            v-model="form.configText"
            type="textarea"
            :rows="5"
            :placeholder="t('admin.connectors.formConfigPlaceholder')"
            data-test="connector-form-config"
          />
        </ElFormItem>
        <ElFormItem :label="t('admin.connectors.formSecrets')">
          <ElInput
            v-model="form.secretsText"
            type="textarea"
            :rows="3"
            :placeholder="
              editingId
                ? t('admin.connectors.formSecretsEditPlaceholder')
                : t('admin.connectors.formSecretsPlaceholder')
            "
            data-test="connector-form-secrets"
          />
        </ElFormItem>
        <ElFormItem :label="t('admin.connectors.formDefault')">
          <ElSwitch v-model="form.is_default" data-test="connector-form-default" />
        </ElFormItem>
      </ElForm>
      <p
        v-if="formError"
        class="sl-form-error"
        role="alert"
        data-test="connector-form-error"
      >
        {{ formError }}
      </p>
      <template #footer>
        <ElButton @click="dialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="saving"
          data-test="connector-form-submit"
          @click="save"
        >
          {{ saving ? t("common.saving") : t("common.save") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>
