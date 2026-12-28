<script setup lang="ts">
import {
  ElAlert,
  ElButton,
  ElCheckbox,
  ElCheckboxGroup,
  ElDialog,
  ElInput,
  ElInputNumber,
  ElMessage,
  ElMessageBox,
  ElRadioButton,
  ElRadioGroup,
  ElTable,
  ElTableColumn,
  ElTabPane,
  ElTabs,
  ElTag,
} from "element-plus";
import { computed, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { copyTextToClipboard } from "../../utils/clipboard";
import { RouterLink } from "vue-router";
import {
  SEARCH_API_KEY_SCOPES,
  platformApi,
  type GatewayNode,
  type GatewayTestSearchResponse,
  type SearchApiKey,
  type SearchApiKeyScope,
  type SearchProject,
} from "../../api/client";
import { suggestApi } from "../../api/suggest";
import { useProjectStore } from "../../stores/project";
import AdvancedJsonDisclosure from "../../ui-kit/AdvancedJsonDisclosure.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import { formatTime } from "../../utils/format";
import {
  buildGatewaySnippet,
  type GatewayScenarioKey,
  type GatewaySnippetLang,
} from "../../utils/gatewayIntegrationSnippets";

const props = withDefaults(
  defineProps<{
    project?: SearchProject | null;
    gateways?: GatewayNode[];
    canManageKeys?: boolean;
  }>(),
  {
    project: null,
    gateways: () => [],
    canManageKeys: true,
  },
);

const { t } = useI18n();
const projectStore = useProjectStore();

const DEFAULT_LOCAL_GATEWAY = "http://127.0.0.1:8787";

const savedUrlInput = ref("");
const savingUrl = ref(false);
const previewUrl = ref("");

const suggestEnabled = ref<boolean | null>(null);

const keys = ref<SearchApiKey[]>([]);
const keysLoading = ref(false);
const keysError = ref("");
const createKeyOpen = ref(false);
const creatingKey = ref(false);
const keyFormError = ref("");
const keyForm = reactive<{
  name: string;
  scopes: SearchApiKeyScope[];
  expires_at: string;
}>({
  name: "",
  scopes: [...SEARCH_API_KEY_SCOPES],
  expires_at: "",
});
const oneTimeKeyOpen = ref(false);
const oneTimeKeyValue = ref("");

const activeScenario = ref<GatewayScenarioKey>("search");
const activeLang = ref<GatewaySnippetLang>("curl");

const tryItQuery = ref("降噪耳机");
const tryItTopK = ref<number>(5);
const tryItApiKey = ref("");
const tryItLoading = ref(false);
const tryItError = ref("");
const tryItResult = ref<GatewayTestSearchResponse | null>(null);

const projectSlug = computed(() => props.project?.slug ?? "default");

const aiAnswerEnabled = computed(() => {
  const caps = props.project?.ai_capabilities;
  if (!caps) return false;
  return Boolean((caps.enabled ?? true) && caps.search_ai_answer);
});

function normalizeNodeUrl(node: GatewayNode): string {
  if (node.admin_url && /^https?:\/\//iu.test(node.admin_url.trim())) {
    return node.admin_url.trim().replace(/\/+$/u, "");
  }
  const host = node.host.trim();
  if (/^https?:\/\//iu.test(host)) return host.replace(/\/+$/u, "");
  return `http://${host.includes(":") ? host : `${host}:8787`}`;
}

const resolvedBase = computed<{
  url: string;
  source: "preview" | "saved" | "node" | "default";
}>(() => {
  const override = previewUrl.value.trim();
  if (override) {
    return { url: override.replace(/\/+$/u, ""), source: "preview" };
  }
  const saved = props.project?.gateway_public_url?.trim();
  if (saved) {
    return { url: saved.replace(/\/+$/u, ""), source: "saved" };
  }
  const onlineNodes = props.gateways.filter((node) => node.status === "online");
  const matchedNode = onlineNodes.find((node) =>
    (node.project_slugs ?? []).includes(projectSlug.value),
  );
  const pickedNode = matchedNode ?? onlineNodes[0];
  if (pickedNode) {
    return { url: normalizeNodeUrl(pickedNode), source: "node" };
  }
  return { url: DEFAULT_LOCAL_GATEWAY, source: "default" };
});

const effectiveBaseUrl = computed(() => resolvedBase.value.url);

const baseSourceLabel = computed(() => {
  if (resolvedBase.value.source === "saved") return t("adminGateways.integration.sourceSaved");
  if (resolvedBase.value.source === "node") return t("adminGateways.integration.sourceNode");
  return t("adminGateways.integration.sourceDefault");
});

const hasActiveAuthKey = computed(() =>
  keys.value.some((entry) => entry.status === "active"),
);

interface EndpointRow {
  key: string;
  method: "POST" | "GET";
  url: string;
  purpose: string;
  suggestDisabled?: boolean;
}

const endpoints = computed<EndpointRow[]>(() => {
  const base = effectiveBaseUrl.value;
  const slug = projectSlug.value;
  const prefix = `${base}/v1/projects/${slug}`;
  const list: EndpointRow[] = [
    {
      key: "search",
      method: "POST",
      url: `${prefix}/search`,
      purpose: t("adminGateways.integration.endpointSearch"),
    },
    {
      key: "suggest",
      method: "POST",
      url: `${prefix}/suggest`,
      purpose: t("adminGateways.integration.endpointSuggest"),
      suggestDisabled: suggestEnabled.value === false,
    },
  ];
  if (aiAnswerEnabled.value) {
    list.push(
      {
        key: "ai-answer-stream",
        method: "POST",
        url: `${prefix}/ai-answer/stream`,
        purpose: t("adminGateways.integration.endpointAiStream"),
      },
      {
        key: "ai-answer",
        method: "POST",
        url: `${prefix}/ai-answer`,
        purpose: t("adminGateways.integration.endpointAiJson"),
      },
    );
  }
  list.push(
    {
      key: "events-click",
      method: "POST",
      url: `${prefix}/events/click`,
      purpose: t("adminGateways.integration.endpointClick"),
    },
    {
      key: "events-conversion",
      method: "POST",
      url: `${prefix}/events/conversion`,
      purpose: t("adminGateways.integration.endpointConversion"),
    },
    {
      key: "readyz",
      method: "GET",
      url: `${base}/readyz`,
      purpose: t("adminGateways.integration.endpointReadyz"),
    },
  );
  return list;
});

const currentSnippet = computed(() =>
  buildGatewaySnippet(activeScenario.value, activeLang.value, {
    baseUrl: effectiveBaseUrl.value,
    projectSlug: projectSlug.value,
    hasAuthKey: hasActiveAuthKey.value,
    sampleQuery: tryItQuery.value.trim() || "降噪耳机",
  }),
);

const contractFields = [
  { name: "query", type: "string", required: true, example: '"降噪耳机" — search query text' },
  { name: "top_k", type: "integer", required: false, example: "10 (range 1–100)" },
  { name: "offset", type: "integer", required: false, example: "0 (pagination offset)" },
  { name: "cursor", type: "string", required: false, example: "opaque cursor token" },
  { name: "filters", type: "object", required: false, example: '{ "category": "耳机" }' },
  { name: "user_context", type: "object", required: false, example: '{ "user_id": "u_1", "session_id": "s_1" }' },
  { name: "boost_clauses", type: "array", required: false, example: "custom boost directives" },
  { name: "exclude_item_ids", type: "string[]", required: false, example: '["sku_blocked"]' },
  { name: "meta.ruleset_version", type: "string | null", required: false, example: '"rp-main-v2" (response)' },
  { name: "meta.ai_answer", type: "object", required: false, example: "{ eligible, answer_token } (when enabled)" },
];

const statusRows = computed(() => [
  { code: "200", desc: t("adminGateways.integration.contractStatus200") },
  { code: "400", desc: t("adminGateways.integration.contractStatus400") },
  { code: "401", desc: t("adminGateways.integration.contractStatus401") },
  { code: "403", desc: t("adminGateways.integration.contractStatus403") },
  { code: "404", desc: t("adminGateways.integration.contractStatus404") },
  { code: "502/504", desc: t("adminGateways.integration.contractStatus502") },
]);

async function copyText(text: string) {
  const ok = await copyTextToClipboard(text);
  if (ok) {
    ElMessage.success(t("adminGateways.integration.copied"));
  } else {
    ElMessage.error(t("adminGateways.integration.copyFailed"));
  }
}

async function loadSuggestStatus(projectId: string) {
  try {
    const res = await suggestApi.getConfig(projectId);
    suggestEnabled.value = Boolean(res.item?.enabled);
  } catch {
    suggestEnabled.value = null;
  }
}

async function loadSearchKeys(projectId: string) {
  if (!props.canManageKeys) {
    keys.value = [];
    return;
  }
  keysLoading.value = true;
  keysError.value = "";
  try {
    keys.value = await platformApi.listSearchApiKeys(projectId);
  } catch {
    keysError.value = t("adminGateways.integration.keyLoadFailed");
    keys.value = [];
  } finally {
    keysLoading.value = false;
  }
}

async function saveGatewayUrl() {
  if (!props.project) return;
  savingUrl.value = true;
  try {
    await projectStore.updateProject(props.project.id, {
      gateway_public_url: savedUrlInput.value.trim() || null,
    });
    ElMessage.success(t("adminGateways.integration.urlSaved"));
  } catch {
    ElMessage.error(t("adminGateways.integration.urlSaveFailed"));
  } finally {
    savingUrl.value = false;
  }
}

async function clearGatewayUrl() {
  savedUrlInput.value = "";
  await saveGatewayUrl();
}

function openCreateKeyDialog() {
  keyForm.name = "";
  keyForm.scopes = [...SEARCH_API_KEY_SCOPES];
  keyForm.expires_at = "";
  keyFormError.value = "";
  createKeyOpen.value = true;
}

async function submitCreateKey() {
  if (!props.project) return;
  keyFormError.value = "";
  if (!keyForm.name.trim()) {
    keyFormError.value = t("adminGateways.integration.keyNameRequired");
    return;
  }
  if (keyForm.scopes.length === 0) {
    keyFormError.value = t("adminGateways.integration.keyScopesRequired");
    return;
  }
  const expires = keyForm.expires_at.trim();
  if (expires && Number.isNaN(Date.parse(expires))) {
    keyFormError.value = t("adminGateways.integration.keyExpiresInvalid");
    return;
  }
  creatingKey.value = true;
  try {
    const res = await platformApi.createSearchApiKey(props.project.id, {
      name: keyForm.name.trim(),
      scopes: [...keyForm.scopes],
      expires_at: expires || null,
    });
    createKeyOpen.value = false;
    oneTimeKeyValue.value = res.key;
    oneTimeKeyOpen.value = true;
    await loadSearchKeys(props.project.id);
  } catch {
    keyFormError.value = t("adminGateways.integration.keyLoadFailed");
  } finally {
    creatingKey.value = false;
  }
}

function useKeyInTryIt() {
  tryItApiKey.value = oneTimeKeyValue.value;
  oneTimeKeyOpen.value = false;
}

async function revokeKey(item: SearchApiKey) {
  if (!props.project) return;
  try {
    await ElMessageBox.confirm(
      t("adminGateways.integration.keyRevokeConfirm", { name: item.name }),
      t("adminGateways.integration.keyRevokeTitle"),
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
    await platformApi.revokeSearchApiKey(props.project.id, item.id);
    ElMessage.success(t("adminGateways.integration.keyRevoked"));
    await loadSearchKeys(props.project.id);
  } catch {
    ElMessage.error(t("adminGateways.integration.keyRevokeFailed"));
  }
}

async function runTryIt() {
  if (!props.project) return;
  tryItError.value = "";
  const query = tryItQuery.value.trim();
  if (!query) {
    tryItError.value = t("adminGateways.integration.tryItQueryRequired");
    return;
  }
  tryItLoading.value = true;
  try {
    const res = await platformApi.testGatewaySearch({
      project_id: props.project.id,
      query,
      top_k: Number(tryItTopK.value) || 5,
      ...(tryItApiKey.value.trim() ? { api_key: tryItApiKey.value.trim() } : {}),
      ...(previewUrl.value.trim() ? { gateway_url: previewUrl.value.trim() } : {}),
    });
    tryItResult.value = res;
  } catch (err) {
    tryItResult.value = null;
    tryItError.value =
      err instanceof Error && err.message
        ? err.message
        : t("adminGateways.integration.tryItFailed");
  } finally {
    tryItLoading.value = false;
  }
}

function keyStatusTone(status: SearchApiKey["status"]): "success" | "warning" | "danger" {
  if (status === "active") return "success";
  if (status === "expired") return "warning";
  return "danger";
}

function keyStatusLabel(status: SearchApiKey["status"]): string {
  if (status === "active") return t("adminGateways.integration.keyStatusActive");
  if (status === "expired") return t("adminGateways.integration.keyStatusExpired");
  return t("adminGateways.integration.keyStatusRevoked");
}

watch(
  () => props.project?.id,
  (projectId) => {
    savedUrlInput.value = props.project?.gateway_public_url ?? "";
    tryItResult.value = null;
    tryItError.value = "";
    if (!aiAnswerEnabled.value && activeScenario.value === "ai_answer") {
      activeScenario.value = "search";
    }
    if (projectId) {
      void loadSuggestStatus(projectId);
      void loadSearchKeys(projectId);
    } else {
      suggestEnabled.value = null;
      keys.value = [];
    }
  },
  { immediate: true },
);

watch(aiAnswerEnabled, (enabled) => {
  if (!enabled && activeScenario.value === "ai_answer") {
    activeScenario.value = "search";
  }
});

watch(
  () => props.project?.gateway_public_url,
  (url) => {
    savedUrlInput.value = url ?? "";
  },
);
</script>

<template>
  <div class="sl-stack" data-test="gateway-integration-panel">
    <ElAlert
      v-if="!project"
      type="info"
      :closable="false"
      show-icon
      :title="t('adminGateways.integration.noProject')"
    />

    <template v-else>
      <!-- M1.1 Base URL configuration -->
      <section class="sl-card sl-stack" data-test="integration-base-url-section">
        <div class="sl-inline sl-inline--between integration-header-row">
          <div>
            <h3 class="integration-section-title">
              {{ t("adminGateways.integration.baseUrlTitle") }}
            </h3>
            <p class="integration-section-desc">
              {{ t("adminGateways.integration.baseUrlDesc") }}
            </p>
          </div>
          <div class="sl-inline">
            <ElTag size="small" effect="plain" data-test="integration-project-slug">
              {{ project.slug }}
            </ElTag>
            <StatusBadge
              :label="baseSourceLabel"
              :tone="resolvedBase.source === 'default' ? 'warning' : 'success'"
            />
          </div>
        </div>

        <ElAlert
          v-if="resolvedBase.source === 'default'"
          type="warning"
          :closable="false"
          show-icon
          data-test="integration-fallback-alert"
          :title="t('adminGateways.integration.fallbackNotice', { url: effectiveBaseUrl })"
        />

        <div class="sl-form-grid sl-form-grid--two">
          <div class="sl-field">
            <span class="sl-field__label">
              {{ t("adminGateways.integration.savedUrlLabel") }}
            </span>
            <div class="sl-inline">
              <ElInput
                v-model="savedUrlInput"
                class="sl-flex-1"
                :placeholder="t('adminGateways.integration.savedUrlPlaceholder')"
                :disabled="!canManageKeys"
                data-test="integration-saved-url-input"
              />
              <ElButton
                v-if="canManageKeys"
                type="primary"
                :loading="savingUrl"
                data-test="integration-saved-url-save"
                @click="saveGatewayUrl"
              >
                {{ t("adminGateways.integration.saveUrlAction") }}
              </ElButton>
              <ElButton
                v-if="canManageKeys && project.gateway_public_url"
                data-test="integration-saved-url-clear"
                @click="clearGatewayUrl"
              >
                {{ t("adminGateways.integration.clearUrlAction") }}
              </ElButton>
            </div>
          </div>

          <div class="sl-field">
            <span class="sl-field__label">
              {{ t("adminGateways.integration.previewUrlLabel") }}
            </span>
            <div class="sl-inline">
              <ElInput
                v-model="previewUrl"
                class="sl-flex-1"
                :placeholder="t('adminGateways.integration.previewUrlPlaceholder')"
                data-test="integration-preview-url-input"
              />
              <ElButton
                v-if="previewUrl"
                data-test="integration-preview-url-reset"
                @click="previewUrl = ''"
              >
                {{ t("adminGateways.integration.resetPreviewAction") }}
              </ElButton>
            </div>
          </div>
        </div>
      </section>

      <!-- M1.2 Dynamic Endpoint Directory -->
      <section class="sl-card sl-stack" data-test="integration-endpoints-section">
        <div>
          <h3 class="integration-section-title">
            {{ t("adminGateways.integration.endpointsTitle") }}
          </h3>
          <p class="integration-section-desc">
            {{ t("adminGateways.integration.endpointsDesc") }}
          </p>
        </div>

        <ElTable :data="endpoints" row-key="key" data-test="integration-endpoints-table">
          <ElTableColumn :label="t('adminGateways.integration.colMethod')" width="88">
            <template #default="{ row }">
              <ElTag
                size="small"
                :type="row.method === 'POST' ? 'primary' : 'info'"
                effect="plain"
              >
                {{ row.method }}
              </ElTag>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('adminGateways.integration.colUrl')" min-width="340">
            <template #default="{ row }">
              <code class="integration-code-inline" :data-test="`endpoint-url-${row.key}`">
                {{ row.url }}
              </code>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('adminGateways.integration.colPurpose')" min-width="260">
            <template #default="{ row }">
              <div class="sl-inline integration-purpose-cell">
                <span>{{ row.purpose }}</span>
                <RouterLink
                  v-if="row.suggestDisabled"
                  to="/rules/suggest"
                  class="integration-inline-link"
                  data-test="suggest-disabled-link"
                >
                  <ElTag size="small" type="warning" effect="plain">
                    {{ t("adminGateways.integration.suggestDisabledTag") }}
                  </ElTag>
                </RouterLink>
              </div>
            </template>
          </ElTableColumn>
          <ElTableColumn width="96" align="right">
            <template #default="{ row }">
              <ElButton
                size="small"
                :data-test="`endpoint-copy-${row.key}`"
                @click="copyText(row.url)"
              >
                {{ t("adminGateways.integration.copyAction") }}
              </ElButton>
            </template>
          </ElTableColumn>
        </ElTable>

        <details class="integration-disclosure">
          <summary>{{ t("adminGateways.integration.defaultRouteTitle") }}</summary>
          <p class="integration-disclosure__body">
            {{ t("adminGateways.integration.defaultRouteDesc", { url: effectiveBaseUrl }) }}
          </p>
        </details>
      </section>

      <!-- M4 Search API Keys -->
      <section class="sl-card sl-stack" data-test="integration-keys-section">
        <div class="sl-inline sl-inline--between integration-header-row">
          <div>
            <h3 class="integration-section-title">
              {{ t("adminGateways.integration.keysTitle") }}
            </h3>
            <p class="integration-section-desc">
              {{ t("adminGateways.integration.keysDesc") }}
            </p>
          </div>
          <ElButton
            v-if="canManageKeys"
            type="primary"
            size="small"
            data-test="search-key-create-open"
            @click="openCreateKeyDialog"
          >
            {{ t("adminGateways.integration.keyCreateAction") }}
          </ElButton>
        </div>

        <ElAlert
          v-if="!canManageKeys"
          type="info"
          :closable="false"
          :title="t('adminGateways.integration.keyNoPermission')"
        />
        <template v-else>
          <p v-if="keysError" class="sl-form-error" role="alert">{{ keysError }}</p>
          <ElTable
            v-loading="keysLoading"
            :data="keys"
            row-key="id"
            data-test="search-keys-table"
            :empty-text="t('adminGateways.integration.keyEmpty')"
          >
            <ElTableColumn prop="name" :label="t('adminGateways.integration.keyColName')" min-width="150" />
            <ElTableColumn :label="t('adminGateways.integration.keyColPrefix')" min-width="150">
              <template #default="{ row }">
                <code class="integration-code-inline">{{ row.key_prefix }}…</code>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('adminGateways.integration.keyColScopes')" min-width="210">
              <template #default="{ row }">
                <div class="sl-inline integration-scope-list">
                  <ElTag v-for="scope in row.scopes" :key="scope" size="small" effect="plain" type="info">
                    {{ scope }}
                  </ElTag>
                </div>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('adminGateways.integration.keyColStatus')" width="100">
              <template #default="{ row }">
                <StatusBadge
                  :label="keyStatusLabel((row as SearchApiKey).status)"
                  :tone="keyStatusTone((row as SearchApiKey).status)"
                />
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('adminGateways.integration.keyColExpires')" width="165">
              <template #default="{ row }">
                {{ row.expires_at ? formatTime(row.expires_at) : t("adminGateways.integration.keyNeverExpires") }}
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('adminGateways.integration.keyColCreated')" width="165">
              <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
            </ElTableColumn>
            <ElTableColumn width="96" align="right">
              <template #default="{ row }">
                <ElButton
                  size="small"
                  type="danger"
                  plain
                  :disabled="row.status === 'revoked'"
                  :data-test="`search-key-revoke-${row.id}`"
                  @click="revokeKey(row as SearchApiKey)"
                >
                  {{ t("adminGateways.integration.keyRevokeAction") }}
                </ElButton>
              </template>
            </ElTableColumn>
          </ElTable>
        </template>
      </section>

      <!-- M2 Scenario Code Snippets & Contract Reference -->
      <section class="sl-card sl-stack" data-test="integration-snippets-section">
        <div class="sl-inline sl-inline--between integration-header-row">
          <div>
            <h3 class="integration-section-title">
              {{ t("adminGateways.integration.snippetsTitle") }}
            </h3>
            <p class="integration-section-desc">
              {{ t("adminGateways.integration.snippetsDesc") }}
            </p>
          </div>
          <div class="sl-inline">
            <ElRadioGroup v-model="activeLang" size="small" data-test="integration-lang-switch">
              <ElRadioButton value="curl">{{ t("adminGateways.integration.langCurl") }}</ElRadioButton>
              <ElRadioButton value="ts">{{ t("adminGateways.integration.langTs") }}</ElRadioButton>
              <ElRadioButton value="python">{{ t("adminGateways.integration.langPython") }}</ElRadioButton>
            </ElRadioGroup>
            <ElButton size="small" data-test="integration-snippet-copy" @click="copyText(currentSnippet)">
              {{ t("adminGateways.integration.copyAction") }}
            </ElButton>
          </div>
        </div>

        <ElTabs v-model="activeScenario" data-test="integration-scenario-tabs">
          <ElTabPane :label="t('adminGateways.integration.scenarioSearch')" name="search" />
          <ElTabPane :label="t('adminGateways.integration.scenarioEvents')" name="events" />
          <ElTabPane
            v-if="aiAnswerEnabled"
            :label="t('adminGateways.integration.scenarioAiAnswer')"
            name="ai_answer"
          />
          <ElTabPane :label="t('adminGateways.integration.scenarioSuggest')" name="suggest" />
        </ElTabs>

        <pre class="integration-code-block" data-test="integration-snippet-code"><code>{{ currentSnippet }}</code></pre>

        <details class="integration-disclosure" data-test="integration-contract-disclosure">
          <summary>{{ t("adminGateways.integration.contractTitle") }}</summary>
          <div class="integration-disclosure__body sl-stack">
            <h4 class="integration-subheading">
              {{ t("adminGateways.integration.contractFieldsHeading") }}
            </h4>
            <ElTable :data="contractFields" size="small">
              <ElTableColumn prop="name" :label="t('adminGateways.integration.contractColField')" min-width="150" />
              <ElTableColumn prop="type" :label="t('adminGateways.integration.contractColType')" width="120" />
              <ElTableColumn :label="t('adminGateways.integration.contractColRequired')" width="90">
                <template #default="{ row }">
                  {{ row.required ? t("adminGateways.integration.contractYes") : t("adminGateways.integration.contractNo") }}
                </template>
              </ElTableColumn>
              <ElTableColumn prop="example" :label="t('adminGateways.integration.contractColExample')" min-width="260" />
            </ElTable>

            <h4 class="integration-subheading">
              {{ t("adminGateways.integration.contractStatusHeading") }}
            </h4>
            <ElTable :data="statusRows" size="small">
              <ElTableColumn prop="code" label="HTTP" width="100" />
              <ElTableColumn prop="desc" :label="t('adminGateways.integration.contractColExample')" min-width="320" />
            </ElTable>
          </div>
        </details>
      </section>

      <!-- M3 Quick Try-It -->
      <section class="sl-card sl-stack" data-test="integration-try-it-section">
        <div class="sl-inline sl-inline--between integration-header-row">
          <div>
            <h3 class="integration-section-title">
              {{ t("adminGateways.integration.tryItTitle") }}
            </h3>
            <p class="integration-section-desc">
              {{ t("adminGateways.integration.tryItDesc") }}
            </p>
          </div>
          <RouterLink
            :to="{ path: '/rules/sandbox', query: { query: tryItQuery.trim() || undefined } }"
            data-test="try-it-sandbox-link"
          >
            <ElButton size="small">{{ t("adminGateways.integration.tryItSandboxLink") }}</ElButton>
          </RouterLink>
        </div>

        <div class="sl-form-grid sl-form-grid--three">
          <div class="sl-field">
            <span class="sl-field__label">{{ t("adminGateways.integration.tryItQuery") }}</span>
            <ElInput
              v-model="tryItQuery"
              :placeholder="t('adminGateways.integration.tryItQueryPlaceholder')"
              data-test="try-it-query"
            />
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("adminGateways.integration.tryItTopK") }}</span>
            <ElInputNumber
              v-model="tryItTopK"
              :min="1"
              :max="100"
              class="integration-full-width"
              data-test="try-it-top-k"
            />
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("adminGateways.integration.tryItApiKey") }}</span>
            <ElInput
              v-model="tryItApiKey"
              type="password"
              show-password
              :placeholder="t('adminGateways.integration.tryItApiKeyPlaceholder')"
              data-test="try-it-api-key"
            />
          </div>
        </div>

        <div>
          <ElButton
            type="primary"
            :loading="tryItLoading"
            data-test="try-it-submit"
            @click="runTryIt"
          >
            {{ tryItLoading ? t("adminGateways.integration.tryItRunning") : t("adminGateways.integration.tryItRun") }}
          </ElButton>
        </div>

        <p v-if="tryItError" class="sl-form-error" role="alert" data-test="try-it-error">
          {{ tryItError }}
        </p>

        <div v-if="tryItResult" class="sl-stack" data-test="try-it-result">
          <div class="integration-status-bar">
            <StatusBadge
              :label="`HTTP ${tryItResult.status}`"
              :tone="tryItResult.ok ? 'success' : 'danger'"
            />
            <span>{{ t("adminGateways.integration.tryItLatency") }}: <strong>{{ tryItResult.summary.took_ms }} ms</strong></span>
            <span>{{ t("adminGateways.integration.tryItTraceId") }}: <code>{{ tryItResult.trace_id || "—" }}</code></span>
            <span>{{ t("adminGateways.integration.tryItRuleset") }}: <code>{{ tryItResult.summary.ruleset_version || "—" }}</code></span>
            <span v-if="tryItResult.summary.experiment_id">
              {{ t("adminGateways.integration.tryItExperiment") }}:
              <code>{{ tryItResult.summary.experiment_id }} / {{ tryItResult.summary.variant_key || "—" }}</code>
            </span>
            <span v-if="aiAnswerEnabled">
              {{ t("adminGateways.integration.tryItAiTicket") }}:
              <strong>
                {{ tryItResult.summary.has_ai_answer_ticket ? t("adminGateways.integration.tryItAiYes") : t("adminGateways.integration.tryItAiNo") }}
              </strong>
            </span>
            <ElButton
              size="small"
              class="integration-copy-json-btn"
              data-test="try-it-copy-json"
              @click="copyText(JSON.stringify(tryItResult.body, null, 2))"
            >
              {{ t("adminGateways.integration.copyAction") }}
            </ElButton>
          </div>

          <AdvancedJsonDisclosure
            :title="t('adminGateways.integration.tryItRawJson')"
            :value="tryItResult.body"
            test-id="try-it-raw-json"
          />
        </div>
      </section>
    </template>

    <!-- Create Search API Key Dialog -->
    <ElDialog
      v-model="createKeyOpen"
      :title="t('adminGateways.integration.keyCreateTitle')"
      width="520px"
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="search-key-create-dialog">
        <div class="sl-field">
          <span class="sl-field__label">{{ t("adminGateways.integration.keyFormName") }}</span>
          <ElInput
            v-model="keyForm.name"
            :placeholder="t('adminGateways.integration.keyFormNamePlaceholder')"
            data-test="search-key-form-name"
          />
        </div>
        <div class="sl-field">
          <span class="sl-field__label">{{ t("adminGateways.integration.keyFormScopes") }}</span>
          <ElCheckboxGroup v-model="keyForm.scopes" data-test="search-key-form-scopes">
            <ElCheckbox v-for="scope in SEARCH_API_KEY_SCOPES" :key="scope" :value="scope">
              {{ scope }}
            </ElCheckbox>
          </ElCheckboxGroup>
        </div>
        <div class="sl-field">
          <span class="sl-field__label">{{ t("adminGateways.integration.keyFormExpires") }}</span>
          <ElInput
            v-model="keyForm.expires_at"
            :placeholder="t('adminGateways.integration.keyFormExpiresPlaceholder')"
            data-test="search-key-form-expires"
          />
        </div>
        <p v-if="keyFormError" class="sl-form-error" role="alert">{{ keyFormError }}</p>
      </div>
      <template #footer>
        <ElButton @click="createKeyOpen = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="creatingKey"
          data-test="search-key-form-submit"
          @click="submitCreateKey"
        >
          {{ t("common.confirm") }}
        </ElButton>
      </template>
    </ElDialog>

    <!-- One-time plaintext key display Dialog -->
    <ElDialog
      v-model="oneTimeKeyOpen"
      :title="t('adminGateways.integration.keyCreatedTitle')"
      width="560px"
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="search-key-onetime-dialog">
        <ElAlert
          type="warning"
          :closable="false"
          show-icon
          :title="t('adminGateways.integration.keyCreatedWarn')"
        />
        <ElInput
          :model-value="oneTimeKeyValue"
          readonly
          class="integration-mono-input"
          data-test="search-key-onetime-value"
        />
      </div>
      <template #footer>
        <ElButton @click="oneTimeKeyOpen = false">{{ t("common.close") }}</ElButton>
        <ElButton data-test="search-key-onetime-fill" @click="useKeyInTryIt">
          {{ t("adminGateways.integration.keyFillTryIt") }}
        </ElButton>
        <ElButton type="primary" data-test="search-key-onetime-copy" @click="copyText(oneTimeKeyValue)">
          {{ t("adminGateways.integration.copyAction") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.integration-header-row {
  flex-wrap: wrap;
  gap: var(--space-2);
}

.integration-section-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
}

.integration-section-desc {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.integration-code-inline {
  font-family: var(--font-mono);
  font-size: 12px;
  word-break: break-all;
}

.integration-code-block {
  margin: 0;
  padding: var(--space-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-muted);
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.6;
  overflow-x: auto;
  white-space: pre;
}

.integration-purpose-cell {
  flex-wrap: wrap;
  gap: 6px;
}

.integration-inline-link {
  text-decoration: none;
}

.integration-scope-list {
  flex-wrap: wrap;
  gap: 4px;
}

.integration-disclosure {
  border-top: 1px solid var(--line);
  padding-top: var(--space-2);
  font-size: 13px;
}

.integration-disclosure summary {
  cursor: pointer;
  color: var(--text-secondary);
  font-weight: 500;
}

.integration-disclosure__body {
  margin-top: var(--space-2);
  color: var(--text-secondary);
}

.integration-subheading {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.integration-full-width {
  width: 100%;
}

.integration-status-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  background: var(--surface-muted);
  font-size: 12.5px;
}

.integration-status-bar code {
  font-family: var(--font-mono);
}

.integration-copy-json-btn {
  margin-left: auto;
}

.integration-mono-input :deep(.el-input__inner) {
  font-family: var(--font-mono);
  font-size: 12px;
}
</style>
