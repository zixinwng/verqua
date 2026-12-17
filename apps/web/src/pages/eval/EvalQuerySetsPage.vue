<script setup lang="ts">
import { ElDialog, ElMessage, ElTable, ElTableColumn } from "element-plus";
import { onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  platformApi,
  type QuerySet,
  type QuerySetDetailResponse,
  type QuerySetItem,
  type QuerySetKind,
} from "../../api/client";
import { useProjectStore } from "../../stores/project";
import MetricTile from "../../ui-kit/MetricTile.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const projectStore = useProjectStore();

const KINDS: QuerySetKind[] = [
  "head",
  "torso",
  "tail",
  "zero_result",
  "regression",
  "custom",
];

const sets = ref<QuerySet[]>([]);
const loading = ref(false);
const loadError = ref("");
const creating = ref(false);
const createError = ref("");
const form = reactive({
  name: "",
  slug: "",
  kind: "regression" as QuerySetKind,
  description: "",
});

const dialogVisible = ref(false);
const activeSet = ref<QuerySetDetailResponse | null>(null);
const itemsLoading = ref(false);
const importText = ref("");
const importing = ref(false);
const importError = ref("");

const kindLabel = (kind: string): string => {
  const key = `querySets.kinds.${kind}`;
  const translated = t(key);
  return translated === key ? kind : translated;
};

async function loadSets() {
  loading.value = true;
  loadError.value = "";
  try {
    sets.value = await platformApi.listQuerySets(
      projectStore.activeProjectId
        ? { project_id: projectStore.activeProjectId }
        : {},
    );
  } catch {
    loadError.value = t("querySets.loadFailed");
  } finally {
    loading.value = false;
  }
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
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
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
    await loadSets();
    openDetail(created.item.id);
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
  importError.value = "";
  try {
    activeSet.value = await platformApi.getQuerySet(id);
  } catch {
    activeSet.value = null;
  } finally {
    itemsLoading.value = false;
  }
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
    ElMessage.success(
      t("querySets.importSucceeded", { version: result.item.version }),
    );
    await loadSets();
  } catch {
    importError.value = t("querySets.importFailed");
  } finally {
    importing.value = false;
  }
}

function setItems(): QuerySetItem[] {
  return activeSet.value?.items ?? [];
}

onMounted(() => {
  if (!projectStore.loaded) void projectStore.load();
  void loadSets();
});
watch(() => projectStore.activeProjectId, () => {
  void loadSets();
});
</script>

<template>
  <div class="sl-stack" data-test="query-sets-page">
    <PageHeader
      :eyebrow="t('querySets.eyebrow')"
      :title="t('querySets.title')"
      :subtitle="t('querySets.subtitle')"
    />

    <section class="sl-card sl-stack">
      <h2 class="sl-card__title">{{ t("querySets.createTitle") }}</h2>
      <div class="sl-form-grid">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("querySets.nameLabel") }}</span>
          <input
            v-model="form.name"
            class="sl-input"
            :placeholder="t('querySets.namePlaceholder')"
            data-test="query-set-name"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("querySets.slugLabel") }}</span>
          <input
            v-model="form.slug"
            class="sl-input"
            :placeholder="t('querySets.slugPlaceholder')"
            data-test="query-set-slug"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("querySets.kindLabel") }}</span>
          <select v-model="form.kind" class="sl-select" data-test="query-set-kind">
            <option v-for="kind in KINDS" :key="kind" :value="kind">
              {{ kindLabel(kind) }}
            </option>
          </select>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("querySets.descriptionLabel") }}</span>
          <input
            v-model="form.description"
            class="sl-input"
            :placeholder="t('querySets.descriptionPlaceholder')"
            data-test="query-set-description"
          />
        </label>
      </div>
      <div class="sl-inline">
        <button
          type="button"
          class="sl-button sl-button--primary"
          :disabled="creating"
          data-test="query-set-create"
          @click="createSet"
        >
          {{ creating ? t("querySets.creating") : t("querySets.createAction") }}
        </button>
      </div>
      <p v-if="createError" class="sl-form-error" role="alert" data-test="query-set-create-error">
        {{ createError }}
      </p>
    </section>

    <section class="sl-card sl-stack">
      <p v-if="loadError" class="sl-form-error" role="alert">{{ loadError }}</p>
      <ElTable v-loading="loading" :data="sets" data-test="query-set-table">
        <ElTableColumn prop="name" :label="t('querySets.colName')" min-width="180" />
        <ElTableColumn :label="t('querySets.colKind')" width="120">
          <template #default="{ row }">
            <StatusBadge :label="kindLabel(row.kind)" tone="info" />
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('querySets.colVersion')" width="100">
          <template #default="{ row }">v{{ row.version }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('querySets.colCount')" width="100">
          <template #default="{ row }">{{ row.item_count ?? 0 }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('querySets.colUpdated')" min-width="180">
          <template #default="{ row }">{{ formatTime(row.updated_at) }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('querySets.colActions')" min-width="200">
          <template #default="{ row }">
            <div class="sl-inline">
              <button
                type="button"
                class="sl-button sl-button--secondary"
                :data-test="`query-set-import-${row.id}`"
                @click="openDetail(row.id)"
              >
                {{ t("querySets.importAction") }}
              </button>
              <button
                type="button"
                class="sl-button sl-button--ghost"
                :data-test="`query-set-delete-${row.id}`"
                @click="removeSet(row)"
              >
                {{ t("querySets.deleteAction") }}
              </button>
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

    <ElDialog
      v-model="dialogVisible"
      :title="activeSet ? `${activeSet.item.name} · v${activeSet.item.version}` : t('querySets.itemsTitle')"
      width="720px"
      data-test="query-set-detail-dialog"
    >
      <div v-if="activeSet" class="sl-stack" v-loading="itemsLoading">
        <div class="sl-grid" style="grid-template-columns: repeat(3, minmax(0, 1fr))">
          <MetricTile :label="t('querySets.colKind')" :value="kindLabel(activeSet.item.kind)" />
          <MetricTile :label="t('querySets.colVersion')" :value="`v${activeSet.item.version}`" />
          <MetricTile :label="t('querySets.colCount')" :value="activeSet.items.length" />
        </div>

        <div class="sl-stack" data-test="query-set-items">
          <span class="sl-field__label">{{ t("querySets.itemsTitle") }}</span>
          <div v-if="setItems().length === 0" class="sl-field__hint">{{ t("querySets.empty") }}</div>
          <ul v-else class="sl-stack" style="margin: 0; padding-left: 18px">
            <li v-for="entry in setItems()" :key="entry.id">
              {{ entry.query }}
              <span v-if="entry.category" class="sl-field__hint"> · {{ entry.category }}</span>
              <span v-if="entry.daily_pv !== null" class="sl-field__hint"> · PV {{ entry.daily_pv }}</span>
            </li>
          </ul>
        </div>

        <div class="sl-stack">
          <h3 class="sl-card__title">{{ t("querySets.importTitle") }}</h3>
          <p class="sl-card__description">{{ t("querySets.importHint") }}</p>
          <textarea
            v-model="importText"
            class="sl-textarea"
            rows="5"
            :placeholder="t('querySets.importPlaceholder')"
            data-test="query-set-items-input"
          />
          <p v-if="importError" class="sl-form-error" role="alert">{{ importError }}</p>
          <div class="sl-inline">
            <button
              type="button"
              class="sl-button sl-button--primary"
              :disabled="importing"
              data-test="query-set-items-submit"
              @click="submitItems"
            >
              {{ importing ? t("querySets.importing") : t("querySets.importSubmit") }}
            </button>
          </div>
        </div>
      </div>
    </ElDialog>
  </div>
</template>
