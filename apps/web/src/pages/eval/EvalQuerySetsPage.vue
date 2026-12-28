<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElDropdownItem,
  ElForm,
  ElFormItem,
  ElInput,
  ElInputNumber,
  ElMessage,
  ElOption,
  ElPagination,
  ElSelect,
  ElTabPane,
  ElTable,
  ElTableColumn,
  ElTabs,
  ElTag,
} from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import {
  ApiError,
  evalApi,
  platformApi,
  type EvalQueryLibraryItem,
  type QuerySet,
  type QuerySetDetailResponse,
  type QuerySetItem,
  type QuerySetKind,
} from "../../api/client";
import QuerySetSamplingWizard from "../../components/eval/QuerySetSamplingWizard.vue";
import TelemetryQuerySetDialog from "../../components/eval/TelemetryQuerySetDialog.vue";
import { useProjectStore } from "../../stores/project";
import MetricTile from "../../ui-kit/MetricTile.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import RowActionsMenu from "../../ui-kit/RowActionsMenu.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const router = useRouter();
const projectStore = useProjectStore();

const KINDS: QuerySetKind[] = [
  "head",
  "torso",
  "tail",
  "zero_result",
  "regression",
  "custom",
];

const activeTab = ref<"sets" | "library">("sets");
const sets = ref<QuerySet[]>([]);
const loading = ref(false);
const loadError = ref("");
const creating = ref(false);
const createError = ref("");
const manualCreateVisible = ref(false);
const samplingVisible = ref(false);
const telemetryVisible = ref(false);
const libraryFileInput = ref<HTMLInputElement | null>(null);
const form = reactive({
  name: "",
  slug: "",
  kind: "regression" as QuerySetKind,
  description: "",
});

const dialogVisible = ref(false);
const activeSet = ref<QuerySetDetailResponse | null>(null);
const itemsLoading = ref(false);
const itemSearch = ref("");
const itemPage = ref(1);
const PAGE_SIZE = 20;
const importText = ref("");
const importing = ref(false);
const importError = ref("");

// Project query library state
const libraryItems = ref<EvalQueryLibraryItem[]>([]);
const libraryTotal = ref(0);
const libraryPage = ref(1);
const libraryCategories = ref<string[]>([]);
const libraryTypes = ref<string[]>([]);
const libraryLoading = ref(false);
const libraryFilters = reactive({
  q: "",
  category: "",
  query_type: "",
  min_pv: undefined as number | undefined,
  max_pv: undefined as number | undefined,
});
const libraryImportVisible = ref(false);
const libraryImportText = ref("");
const libraryImporting = ref(false);

interface SamplingInitialFilters {
  q?: string;
  category?: string | string[];
  query_type?: string | string[];
  min_pv?: number;
  max_pv?: number;
}

const samplingInitialFilters = ref<SamplingInitialFilters | undefined>(undefined);

const projectId = computed(() => projectStore.activeProjectId);

const filteredActiveItems = computed(() => {
  const list = activeSet.value?.items ?? [];
  const q = itemSearch.value.trim().toLowerCase();
  if (!q) return list;
  return list.filter((item) => item.query.toLowerCase().includes(q));
});

const pagedActiveItems = computed(() => {
  const start = (itemPage.value - 1) * PAGE_SIZE;
  return filteredActiveItems.value.slice(start, start + PAGE_SIZE);
});

const activeSpecTag = computed(() => {
  const spec = activeSet.value?.item.spec;
  if (!spec || typeof spec !== "object") return "";
  const s = spec as Record<string, unknown>;
  if (s.seed === undefined && s.library_size === undefined) return "";
  return t("eval.querySetsExt.sampling.specSummary", {
    seed: String(s.seed ?? "—"),
    frameSize: String(s.library_size ?? "—"),
  });
});

const kindLabel = (kind: string | undefined | null): string => {
  if (!kind) return "—";
  const key = `querySets.kinds.${kind}`;
  const translated = t(key);
  return translated === key ? kind : translated;
};

async function loadSets() {
  loading.value = true;
  loadError.value = "";
  try {
    sets.value = await platformApi.listQuerySets(
      projectId.value ? { project_id: projectId.value } : {},
    );
  } catch {
    loadError.value = t("querySets.loadFailed");
  } finally {
    loading.value = false;
  }
}

async function loadLibrary() {
  if (!projectId.value) {
    libraryItems.value = [];
    libraryTotal.value = 0;
    return;
  }
  libraryLoading.value = true;
  try {
    const res = await evalApi.listEvalQueries(projectId.value, {
      q: libraryFilters.q || undefined,
      category: libraryFilters.category || undefined,
      query_type: libraryFilters.query_type || undefined,
      min_pv: libraryFilters.min_pv,
      max_pv: libraryFilters.max_pv,
      limit: PAGE_SIZE,
      offset: (libraryPage.value - 1) * PAGE_SIZE,
    });
    libraryItems.value = res.items;
    libraryTotal.value = res.total;
    if (res.categories) libraryCategories.value = res.categories;
    if (res.query_types) libraryTypes.value = res.query_types;
  } catch {
    libraryItems.value = [];
  } finally {
    libraryLoading.value = false;
  }
}

function openManualCreate() {
  form.name = "";
  form.slug = "";
  form.description = "";
  form.kind = "regression";
  createError.value = "";
  manualCreateVisible.value = true;
}

async function createSet() {
  createError.value = "";
  if (!form.name.trim()) {
    createError.value = t("querySets.nameRequired");
    return;
  }
  creating.value = true;
  try {
    const created = await platformApi.createQuerySet({
      ...(projectId.value ? { project_id: projectId.value } : {}),
      name: form.name.trim(),
      ...(form.slug.trim() ? { slug: form.slug.trim() } : {}),
      kind: form.kind,
      ...(form.description.trim() ? { description: form.description.trim() } : {}),
    });
    ElMessage.success(t("querySets.createSucceeded"));
    form.name = "";
    form.slug = "";
    form.description = "";
    form.kind = "regression";
    manualCreateVisible.value = false;
    await loadSets();
    await openDetail(created.item.id);
  } catch {
    createError.value = t("querySets.createFailed");
  } finally {
    creating.value = false;
  }
}

async function removeSet(row: unknown) {
  const set = row as QuerySet;
  try {
    await platformApi.deleteQuerySet(set.id);
    ElMessage.success(t("querySets.deleteSucceeded"));
    if (activeSet.value?.item.id === set.id) {
      dialogVisible.value = false;
      activeSet.value = null;
    }
    await loadSets();
  } catch {
    ElMessage.error(t("querySets.deleteFailed"));
  }
}

async function openDetail(id: string) {
  dialogVisible.value = true;
  itemsLoading.value = true;
  itemSearch.value = "";
  itemPage.value = 1;
  importError.value = "";
  try {
    activeSet.value = await platformApi.getQuerySet(id);
  } catch {
    activeSet.value = null;
  } finally {
    itemsLoading.value = false;
  }
}

async function deleteActiveItem(item: QuerySetItem) {
  if (!activeSet.value) return;
  try {
    await platformApi.deleteQuerySetItem(activeSet.value.item.id, item.id);
    activeSet.value = await platformApi.getQuerySet(activeSet.value.item.id);
    await loadSets();
  } catch {
    ElMessage.error(t("querySets.deleteFailed"));
  }
}

function useForEval(id: string) {
  void router.push({ path: "/eval/rounds", query: { create: "1", query_set_id: id } });
}

function parseQueriesInput(raw: string): Array<string | Record<string, unknown>> {
  return raw
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(",").map((part) => part.trim());
      if (parts.length > 1) {
        const entry: Record<string, unknown> = { query: parts[0] };
        if (parts[1]) entry.category = parts[1];
        if (parts[2] && Number.isFinite(Number(parts[2]))) {
          entry.daily_pv = Number(parts[2]);
        }
        return entry;
      }
      return line;
    });
}

async function submitItems() {
  const current = activeSet.value;
  if (!current) return;
  importError.value = "";
  const queries = parseQueriesInput(importText.value);
  if (queries.length === 0) {
    importError.value = t("querySets.itemsRequired");
    return;
  }
  importing.value = true;
  try {
    const result = await platformApi.addQuerySetItems(current.item.id, { queries });
    activeSet.value = { item: result.item, items: result.items };
    importText.value = "";
    ElMessage.success(t("querySets.importSucceeded", { version: result.item.version }));
    await loadSets();
  } catch {
    importError.value = t("querySets.importFailed");
  } finally {
    importing.value = false;
  }
}

async function submitLibraryImport() {
  if (!projectId.value) return;
  const content = libraryImportText.value.trim();
  if (!content) return;
  libraryImporting.value = true;
  try {
    const format = content.startsWith("{") || content.startsWith("[") ? "jsonl" : "csv";
    const res = await evalApi.importEvalQueries(projectId.value, { format, content });
    ElMessage.success(`${res.imported} / ${res.total}`);
    libraryImportText.value = "";
    libraryImportVisible.value = false;
    await loadLibrary();
  } catch {
    ElMessage.error(t("querySets.importFailed"));
  } finally {
    libraryImporting.value = false;
  }
}

function searchLibrary() {
  libraryPage.value = 1;
  void loadLibrary();
}

function triggerLibraryFile() {
  libraryFileInput.value?.click();
}

function onLibraryFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    libraryImportText.value = String(reader.result ?? "");
  };
  reader.readAsText(file);
  input.value = "";
}

async function removeLibraryItem(item: EvalQueryLibraryItem) {
  if (!projectId.value) return;
  try {
    await evalApi.deleteEvalQuery(projectId.value, item.id);
    ElMessage.success(t("querySets.deleteSucceeded"));
    await loadLibrary();
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      ElMessage.warning(t("eval.querySetsExt.libraryInUse"));
    } else {
      ElMessage.error(t("querySets.deleteFailed"));
    }
  }
}

function openSamplingWizard(filters?: SamplingInitialFilters) {
  samplingInitialFilters.value = filters;
  samplingVisible.value = true;
}

function openFilteredSampling() {
  openSamplingWizard({
    q: libraryFilters.q.trim() || undefined,
    category: libraryFilters.category || undefined,
    query_type: libraryFilters.query_type || undefined,
    ...(typeof libraryFilters.min_pv === "number" ? { min_pv: libraryFilters.min_pv } : {}),
    ...(typeof libraryFilters.max_pv === "number" ? { max_pv: libraryFilters.max_pv } : {}),
  });
}

async function onSampleCreated(payload: { id: string }) {
  activeTab.value = "sets";
  await loadSets();
  await openDetail(payload.id);
}

async function onTelemetryCreated(payload: { item: QuerySet }) {
  activeTab.value = "sets";
  ElMessage.success(t("eval.telemetryQuerySet.created"));
  await loadSets();
  await openDetail(payload.item.id);
}

function handleGoImportFromSampling() {
  samplingVisible.value = false;
  activeTab.value = "library";
  libraryImportVisible.value = true;
}

watch(activeTab, (tab) => {
  if (tab === "library") void loadLibrary();
});

onMounted(async () => {
  if (!projectStore.loaded) await projectStore.load();
  await Promise.all([loadSets(), loadLibrary()]);
});

watch(projectId, () => {
  void loadSets();
  void loadLibrary();
});
</script>

<template>
  <div class="sl-stack" data-test="query-sets-page">
    <PageHeader
      :eyebrow="t('nav.top.evaluation')"
      :title="t('querySets.title')"
      :subtitle="t('querySets.subtitle')"
    >
      <template #actions>
        <template v-if="activeTab === 'sets'">
          <ElButton
            type="primary"
            data-test="open-sampling-wizard"
            @click="openSamplingWizard()"
          >
            {{ t("ux.eval.querySets.sampleFromLibrary") }}
          </ElButton>
          <ElButton data-test="open-telemetry-query-set" @click="telemetryVisible = true">
            {{ t("ux.eval.querySets.telemetry") }}
          </ElButton>
          <ElButton data-test="open-manual-create" @click="openManualCreate">
            {{ t("ux.eval.querySets.manual") }}
          </ElButton>
        </template>
        <ElButton
          v-else
          type="primary"
          data-test="open-library-import"
          @click="libraryImportVisible = true"
        >
          {{ t("ux.eval.querySets.importLibrary") }}
        </ElButton>
      </template>
    </PageHeader>

    <ElTabs v-model="activeTab" data-test="query-sets-tabs">
      <ElTabPane :label="t('eval.querySetsExt.tabSets')" name="sets">
        <section class="sl-card sl-stack">
          <p v-if="loadError" class="sl-form-error" role="alert">{{ loadError }}</p>
          <ElTable v-loading="loading" :data="sets" data-test="query-set-table">
            <ElTableColumn prop="name" :label="t('querySets.colName')" min-width="180" />
            <ElTableColumn :label="t('eval.querySetsExt.methodLabel')" width="120">
              <template #default="{ row }">
                <ElTag size="small" type="info">
                  {{ t(`eval.querySetsExt.methods.${row.method ?? 'manual'}`) }}
                </ElTag>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('querySets.colKind')" width="110">
              <template #default="{ row }">
                <StatusBadge :label="kindLabel(row.kind)" tone="info" />
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('querySets.colCount')" width="90">
              <template #default="{ row }">{{ row.item_count ?? 0 }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('querySets.colUpdated')" min-width="160">
              <template #default="{ row }">{{ formatTime(row.updated_at) }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('querySets.colActions')" min-width="290">
              <template #default="{ row }">
                <div class="sl-table-actions">
                  <ElButton size="small" type="primary" plain @click="useForEval(row.id)">
                    {{ t("eval.querySetsExt.useForEval") }}
                  </ElButton>
                  <ElButton
                    size="small"
                    :data-test="`query-set-import-${row.id}`"
                    @click="openDetail(row.id)"
                  >
                    {{ t("querySets.importAction") }}
                  </ElButton>
                  <RowActionsMenu :test-id="`query-set-more-${row.id}`">
                    <ElDropdownItem
                      class="is-danger"
                      :data-test="`query-set-delete-${row.id}`"
                      @click="removeSet(row)"
                    >
                      {{ t("querySets.deleteAction") }}
                    </ElDropdownItem>
                  </RowActionsMenu>
                </div>
              </template>
            </ElTableColumn>
            <template #empty>
              <div class="sl-stack" data-test="query-set-empty">
                <span>{{ t("querySets.empty") }}</span>
                <span class="sl-field__hint">{{ t("querySets.emptyHint") }}</span>
              </div>
            </template>
          </ElTable>
        </section>
      </ElTabPane>

      <ElTabPane :label="t('eval.querySetsExt.tabLibrary')" name="library">
        <section class="sl-card sl-stack" data-test="query-library-section">
          <div class="qs-lib-toolbar">
            <ElInput
              v-model="libraryFilters.q"
              clearable
              :placeholder="t('eval.querySetsExt.librarySearch')"
              style="width: 200px"
              data-test="library-filter-search"
              @keyup.enter="searchLibrary"
            />
            <ElSelect
              v-model="libraryFilters.category"
              clearable
              :placeholder="t('eval.querySetsExt.libraryCategory')"
              style="width: 150px"
              data-test="library-filter-category"
            >
              <ElOption v-for="c in libraryCategories" :key="c" :label="c" :value="c" />
            </ElSelect>
            <ElSelect
              v-model="libraryFilters.query_type"
              clearable
              :placeholder="t('eval.querySetsExt.libraryType')"
              style="width: 130px"
              data-test="library-filter-type"
            >
              <ElOption v-for="qt in libraryTypes" :key="qt" :label="qt" :value="qt" />
            </ElSelect>
            <ElInputNumber v-model="libraryFilters.min_pv" :min="0" :placeholder="t('eval.querySetsExt.libraryMinPv')" data-test="library-filter-min-pv" />
            <ElButton @click="searchLibrary">{{ t("common.search") }}</ElButton>
            <ElButton
              plain
              :title="t('ux.eval.querySets.contextualHint')"
              data-test="sample-filtered-library"
              @click="openFilteredSampling"
            >
              {{ t("ux.eval.querySets.sampleFiltered") }}
            </ElButton>
          </div>

          <ElTable v-loading="libraryLoading" :data="libraryItems" size="small" data-test="query-library-table">
            <ElTableColumn prop="text" :label="t('eval.workbench.queryLabel')" min-width="180" />
            <ElTableColumn prop="category" :label="t('eval.workbench.categoryLabel')" width="140" />
            <ElTableColumn prop="query_type" :label="t('eval.querySetsExt.libraryType')" width="100" />
            <ElTableColumn prop="daily_pv" label="PV" width="100" />
            <ElTableColumn :label="t('querySets.colActions')" width="100">
              <template #default="{ row }">
                <ElButton
                  size="small"
                  type="danger"
                  plain
                  @click="removeLibraryItem(row as EvalQueryLibraryItem)"
                >
                  {{ t("common.delete") }}
                </ElButton>
              </template>
            </ElTableColumn>
            <template #empty>
              <span>{{ t("eval.querySetsExt.libraryEmpty") }}</span>
            </template>
          </ElTable>
          <ElPagination
            v-if="libraryTotal > PAGE_SIZE"
            v-model:current-page="libraryPage"
            :page-size="PAGE_SIZE"
            :total="libraryTotal"
            layout="total, prev, pager, next"
            style="align-self: flex-end"
            @current-change="loadLibrary"
          />
        </section>
      </ElTabPane>
    </ElTabs>

    <ElDialog
      v-model="manualCreateVisible"
      :title="t('eval.querySetsExt.createManualTitle')"
      width="560px"
      :close-on-click-modal="false"
      data-test="query-set-create-dialog"
    >
      <ElForm label-position="top">
        <ElFormItem :label="t('querySets.nameLabel')" required>
          <ElInput
            v-model="form.name"
            :placeholder="t('querySets.namePlaceholder')"
            data-test="query-set-name"
          />
        </ElFormItem>
        <div class="qs-two-col">
          <ElFormItem :label="t('querySets.slugLabel')">
            <ElInput
              v-model="form.slug"
              :placeholder="t('querySets.slugPlaceholder')"
              data-test="query-set-slug"
            />
          </ElFormItem>
          <ElFormItem :label="t('querySets.kindLabel')">
            <ElSelect :placeholder="t('common.ph.querySetKind')" v-model="form.kind" style="width: 100%" data-test="query-set-kind">
              <ElOption
                v-for="kind in KINDS"
                :key="kind"
                :label="kindLabel(kind)"
                :value="kind"
              />
            </ElSelect>
          </ElFormItem>
        </div>
        <ElFormItem :label="t('querySets.descriptionLabel')">
          <ElInput
            v-model="form.description"
            type="textarea"
            :rows="2"
            :placeholder="t('querySets.descriptionPlaceholder')"
            data-test="query-set-description"
          />
        </ElFormItem>
      </ElForm>
      <p v-if="createError" class="sl-form-error" role="alert" data-test="query-set-create-error">
        {{ createError }}
      </p>
      <template #footer>
        <ElButton @click="manualCreateVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="creating"
          data-test="query-set-create"
          @click="createSet"
        >
          {{ creating ? t("querySets.creating") : t("querySets.createAction") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="dialogVisible"
      :title="activeSet ? `${activeSet.item.name} · v${activeSet.item.version}` : t('querySets.itemsTitle')"
      width="760px"
      data-test="query-set-detail-dialog"
    >
      <div v-if="activeSet" class="sl-stack" v-loading="itemsLoading">
        <div class="sl-grid" style="grid-template-columns: repeat(3, minmax(0, 1fr))">
          <MetricTile :label="t('eval.querySetsExt.methodLabel')" :value="t(`eval.querySetsExt.methods.${activeSet.item.method ?? 'manual'}`)" />
          <MetricTile :label="t('querySets.colVersion')" :value="`v${activeSet.item.version}`" />
          <MetricTile :label="t('querySets.colCount')" :value="activeSet.items.length" />
        </div>

        <div v-if="activeSpecTag" class="sl-inline">
          <ElTag size="small" type="info">{{ activeSpecTag }}</ElTag>
        </div>

        <div class="sl-inline" style="justify-content: space-between; flex-wrap: wrap">
          <ElInput v-model="itemSearch" clearable :placeholder="t('eval.querySetsExt.librarySearch')" style="width: 240px" @input="itemPage = 1" />
          <ElButton type="primary" plain @click="useForEval(activeSet.item.id)">
            {{ t("eval.querySetsExt.useForEval") }}
          </ElButton>
        </div>

        <ElTable :data="pagedActiveItems" size="small" max-height="260" data-test="query-set-items">
          <ElTableColumn prop="query" :label="t('eval.workbench.queryLabel')" min-width="180" />
          <ElTableColumn prop="category" :label="t('eval.workbench.categoryLabel')" width="130" />
          <ElTableColumn prop="daily_pv" label="PV" width="90" />
          <ElTableColumn prop="stratum" :label="t('eval.querySetsExt.colStratum')" width="90" />
          <ElTableColumn :label="t('eval.querySetsExt.colAction')" width="90">
            <template #default="{ row }">
              <ElButton size="small" type="danger" plain @click="deleteActiveItem(row as QuerySetItem)">
                {{ t("common.delete") }}
              </ElButton>
            </template>
          </ElTableColumn>
        </ElTable>
        <ElPagination
          v-if="filteredActiveItems.length > PAGE_SIZE"
          v-model:current-page="itemPage"
          :page-size="PAGE_SIZE"
          :total="filteredActiveItems.length"
          layout="total, prev, pager, next"
          style="align-self: flex-end"
        />

        <div class="sl-stack">
          <h3 class="sl-card__title">{{ t("querySets.importTitle") }}</h3>
          <p class="sl-card__description">{{ t("querySets.importHint") }}</p>
          <ElInput
            v-model="importText"
            type="textarea"
            :rows="4"
            :placeholder="t('querySets.importPlaceholder')"
            data-test="query-set-items-input"
          />
          <p v-if="importError" class="sl-form-error" role="alert">{{ importError }}</p>
          <div class="sl-inline">
            <ElButton
              type="primary"
              :loading="importing"
              data-test="query-set-items-submit"
              @click="submitItems"
            >
              {{ importing ? t("querySets.importing") : t("querySets.importSubmit") }}
            </ElButton>
          </div>
        </div>
      </div>
    </ElDialog>

    <ElDialog
      v-model="libraryImportVisible"
      :title="t('ux.eval.querySets.importLibrary')"
      width="600px"
      data-test="library-import-dialog"
    >
      <div class="sl-stack">
        <p class="sl-card__description">{{ t("eval.querySetsExt.libraryImportHint") }}</p>
        <div>
          <ElButton size="small" @click="triggerLibraryFile">
            {{ t("eval.standardBank.addTabUpload") }}
          </ElButton>
          <input
            ref="libraryFileInput"
            type="file"
            accept=".csv,.jsonl,.json,.txt"
            style="display: none"
            @change="onLibraryFile"
          />
        </div>
        <ElInput v-model="libraryImportText" type="textarea" :rows="7" />
      </div>
      <template #footer>
        <ElButton @click="libraryImportVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton type="primary" :loading="libraryImporting" @click="submitLibraryImport">
          {{ t("common.submit") }}
        </ElButton>
      </template>
    </ElDialog>

    <TelemetryQuerySetDialog
      v-model="telemetryVisible"
      :project-id="projectId"
    />

    <QuerySetSamplingWizard
      v-model="samplingVisible"
      :project-id="projectId"
      :project-name="projectStore.activeProject?.name ?? ''"
      :library-total="libraryTotal"
      :categories="libraryCategories"
      :query-types="libraryTypes"
      :initial-filters="samplingInitialFilters"
      @created="onSampleCreated"
      @go-import="handleGoImportFromSampling"
    />
  </div>
</template>

<style scoped>
.qs-lib-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.qs-two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
@media (max-width: 640px) {
  .qs-two-col {
    grid-template-columns: 1fr;
  }
}
</style>
