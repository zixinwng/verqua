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
import { platformApi, type Connector, type ConnectorFieldMapping } from "../../api/client";
import ConnectorSchemaEditor from "../../components/admin/ConnectorSchemaEditor.vue";
import { useAsyncData } from "../../composables/useAsyncData";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import RowActionsMenu from "../../ui-kit/RowActionsMenu.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";

const { t } = useI18n();
const CONNECTOR_TYPES: Connector["type"][] = [
  "demo",
  "rest_json",
  "elasticsearch",
  "opensearch",
];
type ConnectorType = Connector["type"];
type AuthMode = "none" | "bearer" | "api_key" | "basic" | "header";

interface StructuredFields {
  baseUrl: string;
  index: string;
  path: string;
  method: string;
  timeoutMs: string;
  authMode: AuthMode;
  apiKey: string;
  token: string;
  username: string;
  password: string;
  headerName: string;
  headerValue: string;
}

function emptyStructured(): StructuredFields {
  return {
    baseUrl: "",
    index: "",
    path: "",
    method: "POST",
    timeoutMs: "",
    authMode: "none",
    apiKey: "",
    token: "",
    username: "",
    password: "",
    headerName: "",
    headerValue: "",
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cloneRecord(value: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return "";
}

function defaultTemplateFor(type: ConnectorType): Record<string, unknown> {
  if (type === "elasticsearch" || type === "opensearch") {
    return {
      baseUrl: "http://127.0.0.1:9200",
      index: "products",
      timeoutMs: 5000,
    };
  }
  if (type === "rest_json") {
    return {
      endpoint: "http://127.0.0.1:8080/search",
      request: { url: "http://127.0.0.1:8080/search", method: "POST" },
      response: {
        items_path: "items",
        fields: { item_id: "item_id", title: "title", price: "price" },
      },
      timeoutMs: 5000,
    };
  }
  return { baseUrl: "http://127.0.0.1:7801" };
}

function splitRestUrl(raw: string): { baseUrl: string; path: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { baseUrl: "", path: "" };
  try {
    const parsed = new URL(trimmed);
    const path = `${parsed.pathname === "/" ? "" : parsed.pathname}${parsed.search}`;
    return { baseUrl: parsed.origin, path };
  } catch {
    return { baseUrl: trimmed, path: "" };
  }
}

function joinRestUrl(base: string, path: string): string {
  const trimmedBase = base.trim().replace(/\/+$/u, "");
  const trimmedPath = path.trim();
  if (!trimmedPath) return trimmedBase;
  return `${trimmedBase}/${trimmedPath.replace(/^\/+/u, "")}`;
}

function normalizeAuthMode(type: ConnectorType, value: unknown): AuthMode {
  const raw = String(value ?? "");
  if (type === "elasticsearch" || type === "opensearch") {
    return raw === "api_key" || raw === "basic" ? raw : "none";
  }
  if (type === "rest_json") {
    return raw === "bearer" || raw === "api_key" || raw === "header" ? raw : "none";
  }
  return "none";
}

const state = useAsyncData(() => platformApi.listConnectors(), [] as Connector[]);
const testingId = ref("");
const dialogVisible = ref(false);
const editingId = ref<string | null>(null);
const saving = ref(false);
const formError = ref("");
const form = reactive({
  name: "",
  type: "demo" as ConnectorType,
  configText: "{}",
  secretsText: "",
  is_default: false,
  advancedMode: false,
});
const structured = reactive<StructuredFields>(emptyStructured());
const schemaMappings = ref<ConnectorFieldMapping[]>([]);
let baseConfig: Record<string, unknown> = {};
let rawConfigEdited = false;
let structuredHeaderName = "";

const dialogTitle = computed(() =>
  editingId.value
    ? t("admin.connectors.editTitle")
    : t("admin.connectors.createTitle"),
);

const isElasticType = computed(
  () => form.type === "elasticsearch" || form.type === "opensearch",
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

function setConfigText(config: Record<string, unknown>) {
  form.configText = JSON.stringify(config, null, 2);
}

function applyConfigToStructured(
  config: Record<string, unknown>,
  type: ConnectorType,
  updateConfigText: boolean,
) {
  baseConfig = cloneRecord(config);
  structuredHeaderName = "";
  Object.assign(structured, emptyStructured());
  if (type === "rest_json") {
    const request = isRecord(config.request) ? config.request : {};
    const fullUrl = firstString(
      request.url,
      config.url,
      config.endpoint,
      config.base_url,
      config.baseUrl,
    );
    const split = splitRestUrl(fullUrl);
    structured.baseUrl = split.baseUrl;
    structured.path = split.path;
    structured.method = firstString(request.method, "POST").toUpperCase() || "POST";
  } else {
    structured.baseUrl = firstString(
      config.baseUrl,
      config.base_url,
      config.url,
      config.endpoint,
    );
    if (type === "elasticsearch" || type === "opensearch") {
      structured.index = typeof config.index === "string" ? config.index : "";
      schemaMappings.value = Array.isArray(config.schema)
        ? JSON.parse(JSON.stringify(config.schema))
        : [];
    } else {
      schemaMappings.value = [];
    }
  }
  const timeout = config.timeoutMs ?? config.timeout_ms;
  if (typeof timeout === "number" && Number.isFinite(timeout)) {
    structured.timeoutMs = String(timeout);
  } else if (typeof timeout === "string" && timeout.trim() !== "") {
    structured.timeoutMs = timeout.trim();
  }
  if (updateConfigText) setConfigText(config);
}

function applyDefaultsForType(type: ConnectorType) {
  rawConfigEdited = false;
  form.secretsText = "";
  applyConfigToStructured(defaultTemplateFor(type), type, true);
}

function openCreate() {
  editingId.value = null;
  form.name = "";
  form.type = "demo";
  form.advancedMode = false;
  form.is_default = false;
  formError.value = "";
  applyDefaultsForType("demo");
  dialogVisible.value = true;
}

function openEdit(value: unknown) {
  const item = value as Connector;
  editingId.value = item.id;
  form.name = item.name;
  form.type = item.type;
  form.advancedMode = false;
  form.secretsText = "";
  form.is_default = item.is_default;
  formError.value = "";
  rawConfigEdited = false;
  applyConfigToStructured(isRecord(item.config) ? item.config : {}, item.type, true);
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

function parseTimeout(): { valid: boolean; value: number | null } {
  const raw = structured.timeoutMs.trim();
  if (!raw) return { valid: true, value: null };
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) return { valid: false, value: null };
  return { valid: true, value: parsed };
}

function buildStructuredConfig(type: ConnectorType): Record<string, unknown> {
  const out = cloneRecord(baseConfig);
  delete out.base_url;
  delete out.url;
  delete out.baseUrl;
  delete out.endpoint;
  delete out.timeout_ms;
  delete out.timeoutMs;

  const timeout = parseTimeout();
  if (timeout.value !== null) out.timeoutMs = timeout.value;
  const baseUrl = structured.baseUrl.trim();

  if (type === "demo") {
    out.baseUrl = baseUrl;
    baseConfig = cloneRecord(out);
    return out;
  }

  if (type === "elasticsearch" || type === "opensearch") {
    out.baseUrl = baseUrl;
    out.index = structured.index.trim();
    if (schemaMappings.value.length > 0) {
      out.schema = schemaMappings.value
        .filter((r) => r.logical_name.trim() && r.source_path.trim())
        .map((r) => ({ ...r }));
    } else {
      delete out.schema;
    }
    baseConfig = cloneRecord(out);
    return out;
  }

  const existingRequest = isRecord(baseConfig.request) ? cloneRecord(baseConfig.request) : {};
  delete existingRequest.url;
  existingRequest.method = structured.method || "POST";
  const fullUrl = joinRestUrl(baseUrl, structured.path);
  out.endpoint = fullUrl;
  out.request = { ...existingRequest, url: fullUrl, method: structured.method || "POST" };
  if (!isRecord(out.response)) {
    out.response = {
      items_path: "items",
      fields: { item_id: "item_id", title: "title", price: "price" },
    };
  }

  const headers = isRecord(baseConfig.headers) ? cloneRecord(baseConfig.headers) : {};
  if (structuredHeaderName && Object.prototype.hasOwnProperty.call(headers, structuredHeaderName)) {
    delete headers[structuredHeaderName];
  }
  if (structured.authMode === "header" && structured.headerName.trim() !== "") {
    const headerName = structured.headerName.trim();
    headers[headerName] = structured.headerValue;
    structuredHeaderName = headerName;
  } else {
    structuredHeaderName = "";
  }
  if (Object.keys(headers).length > 0) {
    out.headers = headers;
  } else {
    delete out.headers;
  }
  baseConfig = cloneRecord(out);
  return out;
}

function syncConfigTextFromStructured() {
  const config = buildStructuredConfig(form.type);
  setConfigText(config);
  rawConfigEdited = false;
}

function onStructuredEdited() {
  rawConfigEdited = false;
  formError.value = "";
  syncConfigTextFromStructured();
}

function setStructuredField(
  key: Exclude<keyof StructuredFields, "authMode">,
  value: unknown,
) {
  structured[key] = String(value ?? "");
  onStructuredEdited();
}

function onSchemaChange(next: ConnectorFieldMapping[]) {
  schemaMappings.value = next;
  onStructuredEdited();
}

function setAuthMode(value: unknown) {
  structured.authMode = normalizeAuthMode(form.type, value);
  onStructuredEdited();
}

function onTypeChange(value: unknown) {
  const next = value as ConnectorType;
  if (!CONNECTOR_TYPES.includes(next)) return;
  const previousBaseUrl = structured.baseUrl;
  const wasEditing = Boolean(editingId.value);
  form.type = next;
  formError.value = "";
  applyDefaultsForType(next);
  if (wasEditing && previousBaseUrl) {
    structured.baseUrl = previousBaseUrl;
    syncConfigTextFromStructured();
  }
}

function onConfigTextInput(value: unknown) {
  form.configText = String(value ?? "");
  rawConfigEdited = true;
  formError.value = "";
  const parsed = parseConfig();
  if (parsed) {
    applyConfigToStructured(parsed, form.type, false);
  }
}

function onSecretsInput(value: unknown) {
  form.secretsText = String(value ?? "");
}

function onAdvancedModeChange(value: unknown) {
  const enabled = Boolean(value);
  formError.value = "";
  if (enabled) {
    form.advancedMode = true;
    if (!rawConfigEdited) syncConfigTextFromStructured();
    return;
  }
  const parsed = parseConfig();
  if (!parsed) {
    formError.value = t("admin.connectors.configInvalid");
    form.advancedMode = true;
    return;
  }
  form.advancedMode = false;
  applyConfigToStructured(parsed, form.type, true);
  syncConfigTextFromStructured();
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

function structuredSecrets(type: ConnectorType): Record<string, unknown> | null {
  if (type === "elasticsearch" || type === "opensearch") {
    if (structured.authMode === "api_key" && structured.apiKey.trim() !== "") {
      return { api_key: structured.apiKey.trim() };
    }
    if (structured.authMode === "basic" && structured.username.trim() !== "") {
      return { username: structured.username.trim(), password: structured.password };
    }
    return null;
  }
  if (type === "rest_json") {
    if (structured.authMode === "bearer" && structured.token.trim() !== "") {
      return { token: structured.token.trim() };
    }
    if (structured.authMode === "api_key" && structured.apiKey.trim() !== "") {
      return { api_key: structured.apiKey.trim() };
    }
  }
  return null;
}

function resolveSecrets(): string | Record<string, unknown> | null | undefined {
  const rawSecrets = parseSecrets();
  const generated = structuredSecrets(form.type);
  if (generated) {
    if (rawSecrets && typeof rawSecrets === "object") {
      return { ...rawSecrets, ...generated };
    }
    return generated;
  }
  return rawSecrets;
}

function validateStructured(): string | null {
  if (structured.baseUrl.trim() === "") return t("admin.connectors.baseUrlRequired");
  if (isElasticType.value && structured.index.trim() === "") {
    return t("admin.connectors.indexRequired");
  }
  if (!parseTimeout().valid) return t("admin.connectors.timeoutInvalid");
  if (isElasticType.value) {
    if (structured.authMode === "api_key" && structured.apiKey.trim() === "") {
      return t("admin.connectors.credentialsRequired");
    }
    if (
      structured.authMode === "basic" &&
      (structured.username.trim() === "" || structured.password.trim() === "")
    ) {
      return t("admin.connectors.credentialsRequired");
    }
  }
  if (form.type === "rest_json") {
    if (structured.authMode === "bearer" && structured.token.trim() === "") {
      return t("admin.connectors.credentialsRequired");
    }
    if (structured.authMode === "api_key" && structured.apiKey.trim() === "") {
      return t("admin.connectors.credentialsRequired");
    }
    if (
      structured.authMode === "header" &&
      (structured.headerName.trim() === "" || structured.headerValue.trim() === "")
    ) {
      return t("admin.connectors.credentialsRequired");
    }
  }
  return null;
}

async function save() {
  formError.value = "";
  if (!form.name.trim()) {
    formError.value = t("admin.connectors.nameRequired");
    return;
  }
  let config: Record<string, unknown> | null;
  if (form.advancedMode || rawConfigEdited) {
    config = parseConfig();
    if (!config) {
      formError.value = t("admin.connectors.configInvalid");
      return;
    }
  } else {
    const validationError = validateStructured();
    if (validationError) {
      formError.value = validationError;
      return;
    }
    config = buildStructuredConfig(form.type);
    setConfigText(config);
  }
  saving.value = true;
  try {
    const secrets = resolveSecrets();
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
      :eyebrow="t('nav.top.admin')"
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
          <div class="sl-table-actions">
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
            <RowActionsMenu :test-id="`connector-more-${row.id}`">
              <ElDropdownItem
                class="is-danger"
                :data-test="`connector-delete-${row.id}`"
                @click="removeConnector(row)"
              >
                {{ t("admin.connectors.deleteAction") }}
              </ElDropdownItem>
            </RowActionsMenu>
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
      width="640px"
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
          <ElSelect
            :placeholder="t('common.ph.connectorType')"
            :model-value="form.type"
            style="width: 100%"
            data-test="connector-form-type"
            @update:model-value="onTypeChange"
          >
            <ElOption
              v-for="type in CONNECTOR_TYPES"
              :key="type"
              :label="type"
              :value="type"
            />
          </ElSelect>
        </ElFormItem>
        <ElFormItem :label="t('admin.connectors.formAdvancedMode')">
          <div class="sl-stack" style="gap: 4px; width: 100%">
            <ElSwitch
              :model-value="form.advancedMode"
              data-test="connector-form-advanced-mode"
              @change="onAdvancedModeChange"
            />
            <span class="sl-field__hint">{{ t("admin.connectors.formAdvancedHint") }}</span>
          </div>
        </ElFormItem>

        <div v-show="!form.advancedMode" class="sl-stack" data-test="connector-structured-form">
          <ElFormItem :label="t('admin.connectors.formBaseUrl')">
            <ElInput
              :model-value="structured.baseUrl"
              :placeholder="t('admin.connectors.formBaseUrlPlaceholder')"
              data-test="connector-form-base-url"
              @update:model-value="setStructuredField('baseUrl', $event)"
            />
          </ElFormItem>
          <ElFormItem v-if="isElasticType" :label="t('admin.connectors.formIndex')">
            <ElInput
              :model-value="structured.index"
              :placeholder="t('admin.connectors.formIndexPlaceholder')"
              data-test="connector-form-index"
              @update:model-value="setStructuredField('index', $event)"
            />
          </ElFormItem>
          <template v-if="form.type === 'rest_json'">
            <ElFormItem :label="t('admin.connectors.formRestPath')">
              <ElInput
                :model-value="structured.path"
                :placeholder="t('admin.connectors.formRestPathPlaceholder')"
                data-test="connector-form-path"
                @update:model-value="setStructuredField('path', $event)"
              />
            </ElFormItem>
            <ElFormItem :label="t('admin.connectors.formMethod')">
              <ElSelect
                :placeholder="t('common.ph.httpMethod')"
                :model-value="structured.method"
                style="width: 100%"
                data-test="connector-form-method"
                @update:model-value="setStructuredField('method', $event)"
              >
                <ElOption
                  v-for="method in ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']"
                  :key="method"
                  :label="method"
                  :value="method"
                />
              </ElSelect>
            </ElFormItem>
          </template>
          <ElFormItem :label="t('admin.connectors.formTimeout')">
            <ElInput
              :model-value="structured.timeoutMs"
              :placeholder="t('admin.connectors.formTimeoutPlaceholder')"
              data-test="connector-form-timeout"
              @update:model-value="setStructuredField('timeoutMs', $event)"
            />
          </ElFormItem>
          <ElFormItem
            v-if="isElasticType || form.type === 'rest_json'"
            :label="t('admin.connectors.formAuthMode')"
          >
            <ElSelect
              :placeholder="t('common.ph.authMode')"
              :model-value="structured.authMode"
              style="width: 100%"
              data-test="connector-form-auth-mode"
              @update:model-value="setAuthMode"
            >
              <ElOption :label="t('admin.connectors.formAuthNone')" value="none" />
              <template v-if="isElasticType">
                <ElOption :label="t('admin.connectors.formAuthApiKey')" value="api_key" />
                <ElOption :label="t('admin.connectors.formAuthBasic')" value="basic" />
              </template>
              <template v-else>
                <ElOption :label="t('admin.connectors.formAuthBearer')" value="bearer" />
                <ElOption :label="t('admin.connectors.formAuthApiKey')" value="api_key" />
                <ElOption :label="t('admin.connectors.formAuthHeader')" value="header" />
              </template>
            </ElSelect>
          </ElFormItem>
          <template v-if="structured.authMode === 'api_key' && (isElasticType || form.type === 'rest_json')">
            <ElFormItem :label="t('admin.connectors.formApiKey')">
              <ElInput
                :model-value="structured.apiKey"
                :placeholder="
                  editingId
                    ? t('admin.connectors.formApiKeyKeepPlaceholder')
                    : t('admin.connectors.formApiKeyPlaceholder')
                "
                data-test="connector-form-api-key"
                @update:model-value="setStructuredField('apiKey', $event)"
              />
            </ElFormItem>
          </template>
          <template v-if="isElasticType && structured.authMode === 'basic'">
            <ElFormItem :label="t('admin.connectors.formUsername')">
              <ElInput
                :model-value="structured.username"
                :placeholder="t('admin.connectors.formUsernamePlaceholder')"
                data-test="connector-form-username"
                @update:model-value="setStructuredField('username', $event)"
              />
            </ElFormItem>
            <ElFormItem :label="t('admin.connectors.formPassword')">
              <ElInput
                :model-value="structured.password"
                type="password"
                show-password
                :placeholder="t('admin.connectors.formPasswordPlaceholder')"
                data-test="connector-form-password"
                @update:model-value="setStructuredField('password', $event)"
              />
            </ElFormItem>
          </template>
          <template v-if="form.type === 'rest_json' && structured.authMode === 'bearer'">
            <ElFormItem :label="t('admin.connectors.formBearerToken')">
              <ElInput
                :model-value="structured.token"
                :placeholder="
                  editingId
                    ? t('admin.connectors.formApiKeyKeepPlaceholder')
                    : t('admin.connectors.formBearerTokenPlaceholder')
                "
                data-test="connector-form-token"
                @update:model-value="setStructuredField('token', $event)"
              />
            </ElFormItem>
          </template>
          <template v-if="form.type === 'rest_json' && structured.authMode === 'header'">
            <ElFormItem :label="t('admin.connectors.formHeaderName')">
              <ElInput
                :model-value="structured.headerName"
                :placeholder="t('admin.connectors.formHeaderNamePlaceholder')"
                data-test="connector-form-header-name"
                @update:model-value="setStructuredField('headerName', $event)"
              />
            </ElFormItem>
            <ElFormItem :label="t('admin.connectors.formHeaderValue')">
              <ElInput
                :model-value="structured.headerValue"
                :placeholder="t('admin.connectors.formHeaderValuePlaceholder')"
                data-test="connector-form-header-value"
                @update:model-value="setStructuredField('headerValue', $event)"
              />
            </ElFormItem>
          </template>
          <ConnectorSchemaEditor
            v-if="isElasticType"
            :model-value="schemaMappings"
            :connector-id="editingId"
            :connector-type="form.type === 'opensearch' ? 'opensearch' : 'elasticsearch'"
            :base-url="structured.baseUrl"
            :index="structured.index"
            :secrets="structuredSecrets(form.type)"
            :timeout-ms="parseTimeout().value ?? undefined"
            @update:model-value="onSchemaChange"
          />
        </div>

        <div v-show="form.advancedMode" class="sl-stack" data-test="connector-advanced-json">
          <ElFormItem :label="t('admin.connectors.formConfig')">
            <ElInput
              :model-value="form.configText"
              type="textarea"
              :rows="6"
              :placeholder="t('admin.connectors.formConfigPlaceholder')"
              data-test="connector-form-config"
              @update:model-value="onConfigTextInput"
            />
          </ElFormItem>
          <ElFormItem :label="t('admin.connectors.formSecrets')">
            <ElInput
              :model-value="form.secretsText"
              type="textarea"
              :rows="3"
              :placeholder="
                editingId
                  ? t('admin.connectors.formSecretsEditPlaceholder')
                  : t('admin.connectors.formSecretsPlaceholder')
              "
              data-test="connector-form-secrets"
              @update:model-value="onSecretsInput"
            />
          </ElFormItem>
        </div>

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
