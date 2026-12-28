<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  ElInputNumber,
  ElMessage,
  ElMessageBox,
  ElOption,
  ElSelect,
  ElSwitch,
  ElTable,
  ElTableColumn,
  ElTag,
} from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  quApi,
  type QuConfigDto,
  type QuDictionaryEntry,
  type QuMode,
} from "../../api/qu";
import type { ParsedQuery, QueryEntityType } from "../../api/types";
import QueryUnderstandingTraceBar from "../../components/rules/QueryUnderstandingTraceBar.vue";
import { useProjectStore } from "../../stores/project";
import PageHeader from "../../ui-kit/PageHeader.vue";

const ENTITY_TYPES: QueryEntityType[] = [
  "brand",
  "product",
  "category",
  "model",
  "attribute",
  "modifier",
  "stopword",
];

const { t } = useI18n();
const projectStore = useProjectStore();
const projectId = computed(() => projectStore.activeProjectId || "");

const loading = ref(false);
const savingConfig = ref(false);
const testingConn = ref(false);
const config = reactive<{
  enabled: boolean;
  mode: QuMode;
  external_endpoint_url: string;
  auth_header: string;
  has_auth_secret: boolean;
  timeout_ms: number;
  min_recall_fallback: number;
  last_health_status: string | null;
}>({
  enabled: false,
  mode: "builtin",
  external_endpoint_url: "",
  auth_header: "",
  has_auth_secret: false,
  timeout_ms: 150,
  min_recall_fallback: 1,
  last_health_status: null,
});

const entries = ref<QuDictionaryEntry[]>([]);
const filterEntity = ref("");
const filterSearch = ref("");

const entryDialogOpen = ref(false);
const editingEntryId = ref<string | null>(null);
const savingEntry = ref(false);
const entryForm = reactive({
  term: "",
  entity_type: "brand" as QueryEntityType,
  required: true,
  weight: 3.0,
  target_fields_text: "brand,title",
  sort_field: "",
  sort_order: "" as "" | "asc" | "desc",
  enabled: true,
});

const importDialogOpen = ref(false);
const csvText = ref("");
const importing = ref(false);

const previewQuery = ref("");
const previewing = ref(false);
const previewResult = ref<ParsedQuery | null>(null);
const previewMode = ref("");
const previewWarning = ref<string | null>(null);

function applyConfigDto(dto: QuConfigDto) {
  config.enabled = dto.enabled;
  config.mode = dto.mode;
  config.external_endpoint_url = dto.external_endpoint_url ?? "";
  config.auth_header = "";
  config.has_auth_secret = dto.has_auth_secret;
  config.timeout_ms = dto.timeout_ms;
  config.min_recall_fallback = dto.min_recall_fallback;
  config.last_health_status = dto.last_health_status;
}

async function loadAll() {
  if (!projectId.value) return;
  loading.value = true;
  try {
    const [cfgRes, dictRes] = await Promise.all([
      quApi.getConfig(projectId.value),
      quApi.listDictionary(projectId.value, {
        ...(filterEntity.value ? { entity_type: filterEntity.value } : {}),
        ...(filterSearch.value.trim() ? { search: filterSearch.value.trim() } : {}),
      }),
    ]);
    applyConfigDto(cfgRes.item);
    entries.value = dictRes.items;
  } catch {
    ElMessage.error(t("qu.loadFailed"));
  } finally {
    loading.value = false;
  }
}

async function saveConfig() {
  if (!projectId.value) return;
  savingConfig.value = true;
  try {
    const res = await quApi.updateConfig(projectId.value, {
      enabled: config.enabled,
      mode: config.mode,
      external_endpoint_url: config.external_endpoint_url.trim() || null,
      ...(config.auth_header.trim() ? { auth_header: config.auth_header.trim() } : {}),
      timeout_ms: config.timeout_ms,
      min_recall_fallback: config.min_recall_fallback,
    });
    applyConfigDto(res.item);
    ElMessage.success(t("qu.configSaved"));
  } catch {
    ElMessage.error(t("qu.saveFailed"));
  } finally {
    savingConfig.value = false;
  }
}

async function testConn() {
  if (!projectId.value) return;
  testingConn.value = true;
  try {
    const res = await quApi.testConnection(projectId.value, {
      ...(config.external_endpoint_url.trim()
        ? { external_endpoint_url: config.external_endpoint_url.trim() }
        : {}),
      ...(config.auth_header.trim() ? { auth_header: config.auth_header.trim() } : {}),
      timeout_ms: config.timeout_ms,
    });
    if (res.ok) {
      ElMessage.success(t("qu.testOk", { ms: res.latency_ms }));
    } else {
      ElMessage.error(t("qu.testFailed", { reason: res.error ?? String(res.status ?? "") }));
    }
  } catch {
    ElMessage.error(t("qu.testFailed", { reason: "request_failed" }));
  } finally {
    testingConn.value = false;
  }
}

function openCreateEntry() {
  editingEntryId.value = null;
  entryForm.term = "";
  entryForm.entity_type = "brand";
  entryForm.required = true;
  entryForm.weight = 3.0;
  entryForm.target_fields_text = "brand,title";
  entryForm.sort_field = "";
  entryForm.sort_order = "";
  entryForm.enabled = true;
  entryDialogOpen.value = true;
}

function openEditEntry(raw: unknown) {
  const row = raw as QuDictionaryEntry;
  editingEntryId.value = row.id;
  entryForm.term = row.term;
  entryForm.entity_type = row.entity_type;
  entryForm.required = row.required;
  entryForm.weight = row.weight;
  entryForm.target_fields_text = (row.target_fields ?? []).join(",");
  entryForm.sort_field = row.sort_field ?? "";
  entryForm.sort_order = row.sort_order ?? "";
  entryForm.enabled = row.enabled;
  entryDialogOpen.value = true;
}

async function saveEntry() {
  if (!projectId.value || !entryForm.term.trim()) return;
  savingEntry.value = true;
  const payload = {
    term: entryForm.term.trim(),
    entity_type: entryForm.entity_type,
    required: entryForm.required,
    weight: entryForm.weight,
    target_fields: entryForm.target_fields_text
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    sort_field: entryForm.sort_field.trim() || null,
    sort_order: entryForm.sort_order || null,
    enabled: entryForm.enabled,
  };
  try {
    if (editingEntryId.value) {
      await quApi.updateEntry(projectId.value, editingEntryId.value, payload);
    } else {
      await quApi.createEntry(projectId.value, payload);
    }
    entryDialogOpen.value = false;
    ElMessage.success(t("qu.entrySaved"));
    await loadAll();
  } catch {
    ElMessage.error(t("qu.saveFailed"));
  } finally {
    savingEntry.value = false;
  }
}

async function deleteEntry(raw: unknown) {
  const row = raw as QuDictionaryEntry;
  if (!projectId.value) return;
  try {
    await ElMessageBox.confirm(
      t("qu.deleteConfirmMessage", { term: row.term }),
      t("qu.deleteConfirmTitle"),
      { type: "warning" },
    );
  } catch {
    return;
  }
  try {
    await quApi.deleteEntry(projectId.value, row.id);
    ElMessage.success(t("qu.entryDeleted"));
    await loadAll();
  } catch {
    ElMessage.error(t("qu.deleteFailed"));
  }
}

async function runImport() {
  if (!projectId.value || !csvText.value.trim()) return;
  importing.value = true;
  try {
    const res = await quApi.importDictionary(projectId.value, { csv: csvText.value });
    importDialogOpen.value = false;
    csvText.value = "";
    ElMessage.success(t("qu.importSuccess", { imported: res.imported, updated: res.updated }));
    await loadAll();
  } catch {
    ElMessage.error(t("qu.importFailed"));
  } finally {
    importing.value = false;
  }
}

async function runPreview() {
  if (!projectId.value || !previewQuery.value.trim()) return;
  previewing.value = true;
  try {
    const res = await quApi.preview(projectId.value, previewQuery.value.trim());
    previewResult.value = res.parsed_query;
    previewMode.value = res.mode;
    previewWarning.value = res.warning;
  } catch {
    ElMessage.error(t("qu.previewFailed"));
  } finally {
    previewing.value = false;
  }
}

watch(projectId, () => {
  void loadAll();
});

onMounted(loadAll);
</script>

<template>
  <div class="sl-stack" data-test="rules-qu-page">
    <PageHeader
      :eyebrow="t('nav.top.governance')"
      :title="t('qu.title')"
      :subtitle="t('qu.subtitle')"
    />

    <section class="sl-card" data-test="qu-config-card">
      <div class="qu-section-head">
        <h3>{{ t("qu.configTitle") }}</h3>
        <ElButton type="primary" :loading="savingConfig" data-test="qu-save-config" @click="saveConfig">
          {{ t("common.save") }}
        </ElButton>
      </div>
      <div class="qu-config-grid">
        <label class="qu-field">
          <span>{{ t("qu.enabled") }}</span>
          <ElSwitch v-model="config.enabled" data-test="qu-enabled-switch" />
        </label>
        <label class="qu-field">
          <span>{{ t("qu.mode") }}</span>
          <ElSelect :placeholder="t('common.ph.quMode')" v-model="config.mode" data-test="qu-mode-select">
            <ElOption :label="t('qu.modes.builtin')" value="builtin" />
            <ElOption :label="t('qu.modes.external')" value="external" />
            <ElOption :label="t('qu.modes.hybrid')" value="hybrid" />
          </ElSelect>
        </label>
        <label class="qu-field">
          <span>{{ t("qu.timeoutMs") }}</span>
          <ElInputNumber v-model="config.timeout_ms" :min="20" :max="5000" />
        </label>
        <label class="qu-field">
          <span>{{ t("qu.minRecallFallback") }}</span>
          <ElInputNumber v-model="config.min_recall_fallback" :min="0" :max="50" />
        </label>
      </div>
      <div
        v-if="config.mode === 'external' || config.mode === 'hybrid'"
        class="qu-external-grid"
      >
        <label class="qu-field" style="flex: 2">
          <span>{{ t("qu.externalEndpoint") }}</span>
          <ElInput
            v-model="config.external_endpoint_url"
            placeholder="https://qu.internal/parse"
            data-test="qu-external-endpoint"
          />
        </label>
        <label class="qu-field" style="flex: 1">
          <span>{{ t("qu.authHeader") }}</span>
          <ElInput
            v-model="config.auth_header"
            :placeholder="config.has_auth_secret ? t('qu.authKeepHint') : 'Bearer ...'"
          />
        </label>
        <ElButton :loading="testingConn" style="align-self: flex-end" @click="testConn">
          {{ t("qu.testConnection") }}
        </ElButton>
      </div>
    </section>

    <section class="sl-card" data-test="qu-preview-card">
      <h3>{{ t("qu.previewTitle") }}</h3>
      <div class="sl-inline" style="gap: 8px; margin-bottom: 10px">
        <ElInput
          v-model="previewQuery"
          :placeholder="t('qu.previewPlaceholder')"
          data-test="qu-preview-input"
          @keyup.enter="runPreview"
        />
        <ElButton type="primary" :loading="previewing" data-test="qu-preview-btn" @click="runPreview">
          {{ t("qu.previewAction") }}
        </ElButton>
      </div>
      <QueryUnderstandingTraceBar
        v-if="previewResult"
        :raw-query="previewResult.raw_query"
        :effective-query="previewResult.normalized_query"
        :parsed-query="previewResult"
      />
      <p v-if="previewWarning" class="sl-form-error" style="margin-top: 6px">
        {{ previewWarning }} ({{ previewMode }})
      </p>
    </section>

    <section class="sl-card" data-test="qu-dict-card">
      <div class="qu-section-head">
        <h3>{{ t("qu.dictTitle") }}</h3>
        <div class="sl-inline" style="gap: 8px; flex-wrap: wrap">
          <ElSelect
            v-model="filterEntity"
            clearable
            :placeholder="t('qu.filterEntity')"
            style="width: 140px"
            @change="loadAll"
          >
            <ElOption
              v-for="et in ENTITY_TYPES"
              :key="et"
              :label="t(`qu.entities.${et}`)"
              :value="et"
            />
          </ElSelect>
          <ElInput
            v-model="filterSearch"
            :placeholder="t('qu.searchPlaceholder')"
            style="width: 180px"
            clearable
            @keyup.enter="loadAll"
          />
          <ElButton data-test="qu-import-open-btn" @click="importDialogOpen = true">
            {{ t("qu.importCsvBtn") }}
          </ElButton>
          <ElButton type="primary" data-test="qu-entry-create-btn" @click="openCreateEntry">
            {{ t("qu.addEntryBtn") }}
          </ElButton>
        </div>
      </div>

      <ElTable :data="entries" v-loading="loading" style="width: 100%" data-test="qu-dict-table">
        <ElTableColumn :label="t('qu.colTerm')" prop="term" min-width="140" />
        <ElTableColumn :label="t('qu.colEntityType')" width="130">
          <template #default="{ row }">
            <ElTag size="small">{{ t(`qu.entities.${row.entity_type}`) }}</ElTag>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('qu.colRequired')" width="100">
          <template #default="{ row }">
            {{ row.required ? "MUST" : "SHOULD" }}
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('qu.colWeight')" prop="weight" width="90" />
        <ElTableColumn :label="t('qu.colTargetFields')" min-width="150">
          <template #default="{ row }">
            {{ (row.target_fields ?? []).join(", ") || "—" }}
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('qu.colSort')" width="140">
          <template #default="{ row }">
            {{ row.sort_field ? `${row.sort_field} ${row.sort_order ?? ""}` : "—" }}
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('common.actions')" width="150">
          <template #default="{ row }">
            <div class="sl-table-actions">
              <ElButton size="small" @click="openEditEntry(row)">{{ t("common.edit") }}</ElButton>
              <ElButton size="small" type="danger" plain @click="deleteEntry(row)">
                {{ t("common.delete") }}
              </ElButton>
            </div>
          </template>
        </ElTableColumn>
      </ElTable>
    </section>

    <ElDialog
      v-model="entryDialogOpen"
      :title="editingEntryId ? t('qu.editEntryTitle') : t('qu.addEntryTitle')"
      width="520px"
      :close-on-click-modal="false"
    >
      <ElForm label-position="top">
        <ElFormItem :label="t('qu.colTerm')">
          <ElInput v-model="entryForm.term" data-test="qu-entry-term" />
        </ElFormItem>
        <ElFormItem :label="t('qu.colEntityType')">
          <ElSelect :placeholder="t('common.ph.entityType')" v-model="entryForm.entity_type" style="width: 100%">
            <ElOption
              v-for="et in ENTITY_TYPES"
              :key="et"
              :label="t(`qu.entities.${et}`)"
              :value="et"
            />
          </ElSelect>
        </ElFormItem>
        <ElFormItem :label="t('qu.colWeight')">
          <ElInputNumber v-model="entryForm.weight" :min="0" :max="100" :step="0.5" />
        </ElFormItem>
        <ElFormItem :label="t('qu.colRequired')">
          <ElSwitch v-model="entryForm.required" />
        </ElFormItem>
        <ElFormItem :label="t('qu.colTargetFields')">
          <ElInput v-model="entryForm.target_fields_text" placeholder="brand,title" />
        </ElFormItem>
        <ElFormItem v-if="entryForm.entity_type === 'modifier'" :label="t('qu.colSort')">
          <div class="sl-inline" style="gap: 8px; width: 100%">
            <ElInput v-model="entryForm.sort_field" placeholder="price" />
            <ElSelect :placeholder="t('common.ph.sortOrder')" v-model="entryForm.sort_order" style="width: 120px">
              <ElOption label="ASC" value="asc" />
              <ElOption label="DESC" value="desc" />
            </ElSelect>
          </div>
        </ElFormItem>
      </ElForm>
      <template #footer>
        <ElButton @click="entryDialogOpen = false">{{ t("common.cancel") }}</ElButton>
        <ElButton type="primary" :loading="savingEntry" data-test="qu-entry-submit" @click="saveEntry">
          {{ t("common.save") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="importDialogOpen"
      :title="t('qu.importCsvTitle')"
      width="580px"
      :close-on-click-modal="false"
    >
      <p style="font-size: 12px; color: var(--text-secondary); margin-bottom: 8px">
        {{ t("qu.importCsvHint") }}
      </p>
      <ElInput
        v-model="csvText"
        type="textarea"
        :rows="8"
        :placeholder="t('qu.importCsvPlaceholder')"
        data-test="qu-import-csv-input"
      />
      <template #footer>
        <ElButton @click="importDialogOpen = false">{{ t("common.cancel") }}</ElButton>
        <ElButton type="primary" :loading="importing" data-test="qu-import-submit" @click="runImport">
          {{ t("qu.importCsvBtn") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.qu-section-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}
.qu-section-head h3 {
  margin: 0;
  font-size: 15px;
}
.qu-config-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 14px;
}
.qu-external-grid {
  display: flex;
  gap: 12px;
  margin-top: 14px;
  flex-wrap: wrap;
}
.qu-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  color: var(--text-secondary);
}
</style>
