<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElInput,
  ElMessage,
  ElOption,
  ElSelect,
  ElSwitch,
  ElTabPane,
  ElTable,
  ElTableColumn,
  ElTabs,
  ElTag,
} from "element-plus";
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  platformApi,
  type ConnectorDryRunResult,
  type ConnectorFieldMapping,
  type LogicalFieldType,
} from "../../api/client";

const ES_TYPES: LogicalFieldType[] = [
  "keyword",
  "text",
  "number",
  "boolean",
  "date",
  "nested",
];

const props = defineProps<{
  modelValue: ConnectorFieldMapping[];
  connectorId?: string | null;
  connectorType: "elasticsearch" | "opensearch";
  baseUrl: string;
  index: string;
  secrets?: Record<string, unknown> | null;
  timeoutMs?: number;
}>();

const emit = defineEmits<{
  (e: "update:modelValue", value: ConnectorFieldMapping[]): void;
}>();

const { t } = useI18n();
const introspecting = ref(false);
const dryRunOpen = ref(false);
const dryRunning = ref(false);
const dryRunQuery = ref("");
const dryRunCategory = ref("");
const dryRunError = ref("");
const dryRunResult = ref<ConnectorDryRunResult | null>(null);
const dryRunTab = ref<"mapped" | "dsl" | "raw">("mapped");

function updateRow(idx: number, patch: Partial<ConnectorFieldMapping>) {
  const next = props.modelValue.map((row, i) => (i === idx ? { ...row, ...patch } : row));
  emit("update:modelValue", next);
}

function updateScale(idx: number, raw: string) {
  const trimmed = raw.trim();
  const row = props.modelValue[idx];
  if (!row) return;
  const num = Number(trimmed);
  const transform =
    trimmed !== "" && Number.isFinite(num) && num !== 0
      ? { ...(row.transform ?? {}), scale: num }
      : row.transform
        ? { ...row.transform, scale: undefined }
        : undefined;
  const cleaned =
    transform && Object.values(transform).some((v) => v !== undefined) ? transform : undefined;
  updateRow(idx, { transform: cleaned });
}

function updateWeight(idx: number, raw: string) {
  const trimmed = raw.trim();
  const num = Number(trimmed);
  updateRow(idx, {
    search_weight:
      trimmed !== "" && Number.isFinite(num) && num > 0 ? num : undefined,
  });
}

function addField() {
  emit("update:modelValue", [
    ...props.modelValue,
    {
      logical_name: "",
      display_name: "",
      source_path: "",
      query_field: "",
      es_type: "keyword",
      filterable: true,
      feature_eligible: false,
    },
  ]);
}

function removeField(idx: number) {
  emit(
    "update:modelValue",
    props.modelValue.filter((_, i) => i !== idx),
  );
}

async function runIntrospect() {
  if (!props.connectorId && (!props.baseUrl.trim() || !props.index.trim())) {
    ElMessage.warning(t("connectorSchema.introspectMissingEndpoint"));
    return;
  }
  introspecting.value = true;
  try {
    const result = await platformApi.introspectConnector({
      ...(props.connectorId ? { connector_id: props.connectorId } : {}),
      type: props.connectorType,
      baseUrl: props.baseUrl.trim(),
      index: props.index.trim(),
      ...(props.secrets ? { secrets: props.secrets } : {}),
      ...(props.timeoutMs ? { timeoutMs: props.timeoutMs } : {}),
    });
    emit("update:modelValue", result.recommended_schema ?? []);
    ElMessage.success(
      t("connectorSchema.introspectSuccess", {
        count: result.recommended_schema?.length ?? 0,
      }),
    );
  } catch {
    ElMessage.error(t("connectorSchema.introspectFailed"));
  } finally {
    introspecting.value = false;
  }
}

function openDryRun() {
  dryRunError.value = "";
  dryRunResult.value = null;
  dryRunTab.value = "mapped";
  dryRunOpen.value = true;
}

async function executeDryRun() {
  if (!dryRunQuery.value.trim()) {
    dryRunError.value = t("connectorSchema.dryRunQueryRequired");
    return;
  }
  dryRunError.value = "";
  dryRunning.value = true;
  try {
    const filters: Record<string, unknown> = {};
    if (dryRunCategory.value.trim()) {
      filters.category = [dryRunCategory.value.trim()];
    }
    const result = await platformApi.dryRunConnector({
      ...(props.connectorId ? { connector_id: props.connectorId } : {}),
      type: props.connectorType,
      baseUrl: props.baseUrl.trim(),
      index: props.index.trim(),
      schema: props.modelValue.filter((r) => r.logical_name.trim() && r.source_path.trim()),
      ...(props.secrets ? { secrets: props.secrets } : {}),
      query: dryRunQuery.value.trim(),
      top_k: 5,
      ...(Object.keys(filters).length > 0 ? { filters } : {}),
    });
    dryRunResult.value = result;
  } catch {
    dryRunError.value = t("connectorSchema.dryRunFailed");
  } finally {
    dryRunning.value = false;
  }
}
</script>

<template>
  <section class="schema-editor" data-test="connector-schema-section">
    <div class="schema-editor__head">
      <div>
        <div class="schema-editor__title">{{ t("connectorSchema.title") }}</div>
        <div class="schema-editor__hint">{{ t("connectorSchema.subtitle") }}</div>
      </div>
      <div class="sl-inline" style="gap: 8px">
        <ElButton
          size="small"
          :loading="introspecting"
          data-test="connector-introspect-btn"
          @click="runIntrospect"
        >
          {{ t("connectorSchema.introspectBtn") }}
        </ElButton>
        <ElButton
          size="small"
          type="primary"
          plain
          data-test="connector-dryrun-btn"
          @click="openDryRun"
        >
          {{ t("connectorSchema.dryRunBtn") }}
        </ElButton>
        <ElButton size="small" data-test="connector-schema-add-btn" @click="addField">
          {{ t("connectorSchema.addFieldBtn") }}
        </ElButton>
      </div>
    </div>

    <ElTable
      v-if="modelValue.length > 0"
      :data="modelValue"
      size="small"
      border
      data-test="connector-schema-table"
      style="width: 100%; margin-top: 8px"
    >
      <ElTableColumn :label="t('connectorSchema.colLogicalName')" min-width="120">
        <template #default="{ row, $index }">
          <ElInput
            :model-value="row.logical_name"
            size="small"
            @update:model-value="updateRow($index, { logical_name: $event })"
          />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('connectorSchema.colSourcePath')" min-width="140">
        <template #default="{ row, $index }">
          <ElInput
            :model-value="row.source_path"
            size="small"
            @update:model-value="updateRow($index, { source_path: $event })"
          />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('connectorSchema.colQueryField')" min-width="140">
        <template #default="{ row, $index }">
          <ElInput
            :model-value="row.query_field ?? ''"
            size="small"
            @update:model-value="updateRow($index, { query_field: $event })"
          />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('connectorSchema.colType')" width="110">
        <template #default="{ row, $index }">
          <ElSelect
            :placeholder="t('common.ph.fieldType')"
            :model-value="row.es_type"
            size="small"
            style="width: 100%"
            @update:model-value="updateRow($index, { es_type: $event as LogicalFieldType })"
          >
            <ElOption v-for="tp in ES_TYPES" :key="tp" :label="tp" :value="tp" />
          </ElSelect>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('connectorSchema.colScale')" width="84">
        <template #default="{ row, $index }">
          <ElInput
            :model-value="row.transform?.scale !== undefined ? String(row.transform.scale) : ''"
            size="small"
            placeholder="0.01"
            @update:model-value="updateScale($index, $event)"
          />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('connectorSchema.colSearchWeight')" width="118">
        <template #default="{ row, $index }">
          <ElInput
            v-if="row.es_type === 'nested'"
            :model-value="row.nested_path ?? ''"
            size="small"
            :placeholder="t('connectorSchema.nestedPathPlaceholder')"
            data-test="connector-schema-nested-path"
            @update:model-value="updateRow($index, { nested_path: $event })"
          />
          <ElInput
            v-else-if="row.searchable"
            :model-value="row.search_weight !== undefined ? String(row.search_weight) : ''"
            size="small"
            placeholder="1"
            data-test="connector-schema-search-weight"
            @update:model-value="updateWeight($index, $event)"
          />
          <span v-else style="color: var(--text-faint); font-size: 12px">—</span>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('connectorSchema.colFlags')" width="170">
        <template #default="{ row, $index }">
          <div class="schema-editor__flags">
            <label>
              <ElSwitch
                :model-value="Boolean(row.searchable)"
                size="small"
                @change="updateRow($index, { searchable: Boolean($event) })"
              />
              <span>{{ t("connectorSchema.flagSearch") }}</span>
            </label>
            <label>
              <ElSwitch
                :model-value="Boolean(row.filterable)"
                size="small"
                @change="updateRow($index, { filterable: Boolean($event) })"
              />
              <span>{{ t("connectorSchema.flagFilter") }}</span>
            </label>
            <label>
              <ElSwitch
                :model-value="Boolean(row.feature_eligible)"
                size="small"
                @change="updateRow($index, { feature_eligible: Boolean($event) })"
              />
              <span>{{ t("connectorSchema.flagFeature") }}</span>
            </label>
          </div>
        </template>
      </ElTableColumn>
      <ElTableColumn width="96" align="center">
        <template #default="{ $index }">
          <ElButton
            size="small"
            type="danger"
            plain
            @click="removeField($index)"
          >
            {{ t("common.delete") }}
          </ElButton>
        </template>
      </ElTableColumn>
    </ElTable>
    <p v-else class="schema-editor__empty">{{ t("connectorSchema.empty") }}</p>

    <ElDialog
      v-model="dryRunOpen"
      :title="t('connectorSchema.dryRunDialogTitle')"
      width="860px"
      append-to-body
      :close-on-click-modal="false"
      data-test="connector-dryrun-dialog"
    >
      <div class="sl-stack" style="gap: 12px">
        <div class="dryrun-controls">
          <ElInput
            v-model="dryRunQuery"
            :placeholder="t('connectorSchema.dryRunQueryPlaceholder')"
            data-test="connector-dryrun-query"
            @keyup.enter="executeDryRun"
          />
          <ElInput
            v-model="dryRunCategory"
            style="max-width: 200px"
            :placeholder="t('connectorSchema.dryRunCategoryPlaceholder')"
            data-test="connector-dryrun-category"
          />
          <ElButton
            type="primary"
            :loading="dryRunning"
            data-test="connector-dryrun-run-btn"
            @click="executeDryRun"
          >
            {{ t("connectorSchema.dryRunExecute") }}
          </ElButton>
        </div>
        <p v-if="dryRunError" class="sl-form-error" role="alert">{{ dryRunError }}</p>

        <template v-if="dryRunResult">
          <div class="sl-inline" style="gap: 8px; flex-wrap: wrap">
            <ElTag size="small" type="info">
              {{ t("connectorSchema.dryRunTotal", { count: dryRunResult.total }) }}
            </ElTag>
            <ElTag size="small" type="info">{{ dryRunResult.took_ms }}ms</ElTag>
            <ElTag
              v-for="w in dryRunResult.warnings"
              :key="w.code"
              size="small"
              type="warning"
            >
              {{ w.code }}
            </ElTag>
          </div>
          <ElTabs v-model="dryRunTab">
            <ElTabPane :label="t('connectorSchema.tabMappedItems')" name="mapped">
              <div class="dryrun-cards" data-test="connector-dryrun-mapped">
                <div
                  v-for="item in dryRunResult.mapped_items"
                  :key="item.item_id"
                  class="dryrun-item"
                >
                  <div class="dryrun-item__title">{{ item.title || item.item_id }}</div>
                  <div class="dryrun-item__meta">
                    <span>ID: {{ item.item_id }}</span>
                    <span v-if="item.price !== null && item.price !== undefined">
                      ¥{{ item.price }}
                    </span>
                    <span v-if="item.category">{{ item.category }}</span>
                    <span v-if="item.brand">{{ item.brand }}</span>
                  </div>
                  <div
                    v-if="item.attributes && Object.keys(item.attributes).length > 0"
                    class="dryrun-item__attrs"
                  >
                    {{ JSON.stringify(item.attributes) }}
                  </div>
                </div>
              </div>
            </ElTabPane>
            <ElTabPane :label="t('connectorSchema.tabEsDsl')" name="dsl">
              <pre class="dryrun-code" data-test="connector-dryrun-dsl">{{
                JSON.stringify(dryRunResult.dsl, null, 2)
              }}</pre>
            </ElTabPane>
            <ElTabPane :label="t('connectorSchema.tabRawSource')" name="raw">
              <pre class="dryrun-code" data-test="connector-dryrun-raw">{{
                JSON.stringify(dryRunResult.raw_hits, null, 2)
              }}</pre>
            </ElTabPane>
          </ElTabs>
        </template>
      </div>
      <template #footer>
        <ElButton @click="dryRunOpen = false">{{ t("common.close") }}</ElButton>
      </template>
    </ElDialog>
  </section>
</template>

<style scoped>
.schema-editor {
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 12px;
  background: var(--surface-muted);
}
.schema-editor__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.schema-editor__title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}
.schema-editor__hint,
.schema-editor__empty {
  font-size: 12px;
  color: var(--text-secondary);
  margin: 4px 0 0;
}
.schema-editor__flags {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
.schema-editor__flags label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--text-secondary);
}
.dryrun-controls {
  display: flex;
  gap: 8px;
  align-items: center;
}
.dryrun-cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 10px;
}
.dryrun-item {
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 10px;
  background: var(--surface);
}
.dryrun-item__title {
  font-size: 13px;
  font-weight: 500;
  margin-bottom: 4px;
}
.dryrun-item__meta {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--text-secondary);
}
.dryrun-item__attrs {
  margin-top: 6px;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-secondary);
  word-break: break-all;
}
.dryrun-code {
  margin: 0;
  padding: 12px;
  background: var(--surface-muted);
  border-radius: 6px;
  font-family: var(--font-mono);
  font-size: 12px;
  max-height: 360px;
  overflow: auto;
}
</style>
