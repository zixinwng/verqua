<script setup lang="ts">
import { ElButton, ElDrawer, ElMessage } from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import { experimentsApi, type Experiment, type ExperimentLayer } from "../../api/client";
import { useProjectStore } from "../../stores/project";
import { useAsyncData } from "../../composables/useAsyncData";
import AppButton from "../../ui-kit/AppButton.vue";
import DataTable from "../../ui-kit/DataTable.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { DataTableColumn, DataTableRow, StatusTone } from "../../ui-kit/types";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const projectStore = useProjectStore();

const selectedLayer = ref("");
const layersState = useAsyncData(
  () =>
    experimentsApi.listLayers(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  [] as ExperimentLayer[],
);
const state = useAsyncData(
  () =>
    experimentsApi.listExperiments({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      ...(selectedLayer.value ? { layer_id: selectedLayer.value } : {}),
    }),
  [] as Experiment[],
);

watch(
  () => projectStore.activeProjectId,
  () => {
    selectedLayer.value = "";
    void Promise.all([layersState.run(), state.run()]);
  },
);

const layerDrawerVisible = ref(false);
const layerCreating = ref(false);
const layerError = ref("");
const layerForm = reactive({ name: "", description: "", salt: "" });
const startingId = ref("");

const layerNames = computed(() => {
  const map = new Map<string, string>();
  for (const layer of layersState.data.value) map.set(layer.id, layer.name);
  return map;
});

const columns = computed<DataTableColumn[]>(() => [
  { key: "name", label: t("experiments.list.colName") },
  { key: "status", label: t("experiments.list.colStatus") },
  { key: "layer_name", label: t("experiments.list.colLayer") },
  { key: "traffic", label: t("experiments.list.colTraffic"), mono: true },
  { key: "decision", label: t("experiments.list.colDecision") },
  { key: "created_at", label: t("experiments.list.colCreatedAt") },
  { key: "actions", label: t("experiments.list.colActions"), align: "right" },
]);

function toRows(items: Experiment[]): DataTableRow[] {
  return items.map((item) => ({
    id: item.id,
    name: item.name ?? "—",
    status: item.status ?? "draft",
    layer_id: item.layer_id,
    layer_name: layerNames.value.get(item.layer_id) ?? item.layer_id ?? "—",
    traffic: `${item.range_start}-${item.range_end}`,
    decision: item.decision ?? "",
    created_at: item.created_at,
  }));
}

function statusLabel(status: unknown): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `experiments.list.statuses.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function statusTone(status: unknown): StatusTone {
  if (status === "running") return "success";
  if (status === "draft") return "warning";
  if (status === "paused") return "info";
  if (status === "concluded") return "accent";
  return "neutral";
}

function decisionLabel(decision: unknown): string {
  if (typeof decision !== "string" || !decision) return "—";
  const key = `experiments.list.decisions.${decision}`;
  const translated = t(key);
  return translated === key ? decision : translated;
}

function decisionTone(decision: unknown): StatusTone {
  if (decision === "rollout") return "success";
  if (decision === "rollback") return "danger";
  if (decision === "extend") return "warning";
  if (decision === "investigate" || decision === "investigate_relevance") return "info";
  return "neutral";
}

async function reloadExperiments() {
  await state.run();
}

watch(selectedLayer, reloadExperiments);

async function startExperiment(id: string) {
  if (!id) return;
  startingId.value = id;
  try {
    const updated = await experimentsApi.startExperiment(id);
    state.data.value = state.data.value.map((item) => (item.id === id ? updated : item));
    ElMessage.success(t("experiments.list.startDone"));
  } catch {
    ElMessage.error(t("experiments.list.startFailed"));
  } finally {
    startingId.value = "";
  }
}

async function openLayers() {
  layerDrawerVisible.value = true;
  if (!layersState.loaded.value) await layersState.run();
}

async function createLayer() {
  layerError.value = "";
  const name = layerForm.name.trim();
  const description = layerForm.description.trim();
  const salt = layerForm.salt.trim();
  if (!name) {
    layerError.value = t("experiments.list.layerNameRequired");
    return;
  }
  if (salt && !/^[0-9a-f]{16}$/u.test(salt)) {
    layerError.value = t("experiments.list.layerSaltInvalid");
    return;
  }
  layerCreating.value = true;
  try {
    const created = await experimentsApi.createLayer({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      name,
      ...(description ? { description } : {}),
      ...(salt ? { salt } : {}),
    });
    layersState.data.value = [...layersState.data.value, created];
    layerForm.name = "";
    layerForm.description = "";
    layerForm.salt = "";
    ElMessage.success(t("experiments.list.layerCreated"));
  } catch {
    layerError.value = t("experiments.list.layerCreateFailed");
  } finally {
    layerCreating.value = false;
  }
}

onMounted(async () => {
  await Promise.all([layersState.run(), state.run()]);
});
</script>

<template>
  <div class="sl-stack" data-test="experiments-list-page">
    <PageHeader
      :eyebrow="t('experiments.list.eyebrow')"
      :title="t('experiments.list.title')"
      :subtitle="t('experiments.list.subtitle')"
    >
      <template #actions>
        <ElButton data-test="experiment-layers-open" @click="openLayers">
          {{ t("experiments.list.layersAction") }}
        </ElButton>
        <router-link class="sl-button sl-button--primary sl-button--sm" to="/experiments/new">
          {{ t("nav.sidebar.experiments.new") }}
        </router-link>
      </template>
    </PageHeader>

    <section class="sl-card sl-inline" style="flex-wrap: wrap; align-items: flex-end">
      <label class="sl-field">
        <span class="sl-field__label">{{ t("experiments.list.layerFilterLabel") }}</span>
        <select v-model="selectedLayer" class="sl-select" data-test="experiments-layer-filter">
          <option value="">{{ t("experiments.list.layerFilterAll") }}</option>
          <option v-for="layer in layersState.data.value" :key="layer.id" :value="layer.id">
            {{ layer.name }}
          </option>
        </select>
      </label>
    </section>

    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('experiments.list.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <DataTable
      v-else
      :columns="columns"
      :rows="toRows(state.data.value)"
      :loading="state.loading.value"
      :loading-label="t('common.loading')"
      :empty-title="t('experiments.list.empty')"
      :empty-description="t('experiments.list.emptyHint')"
      test-id="experiments-list-table"
    >
      <template #cell-name="{ row }">
        <RouterLink
          :to="`/experiments/${row.id}`"
          :data-test="`experiment-detail-link-${row.id}`"
        >
          {{ row.name }}
        </RouterLink>
      </template>
      <template #cell-status="{ value }">
        <StatusBadge :label="statusLabel(value)" :tone="statusTone(value)" />
      </template>
      <template #cell-decision="{ value }">
        <StatusBadge
          v-if="value"
          :label="decisionLabel(value)"
          :tone="decisionTone(value)"
        />
        <span v-else>—</span>
      </template>
      <template #cell-created_at="{ value }">{{ formatTime(value) }}</template>
      <template #cell-actions="{ row }">
        <div class="sl-inline" style="justify-content: flex-end">
          <AppButton
            v-if="row.status === 'draft'"
            variant="primary"
            size="sm"
            :loading="startingId === row.id"
            :test-id="`experiment-start-${row.id}`"
            @click="startExperiment(String(row.id ?? ''))"
          >
            {{
              startingId === row.id
                ? t("experiments.list.starting")
                : t("experiments.list.startAction")
            }}
          </AppButton>
          <RouterLink
            class="sl-button sl-button--secondary sl-button--sm"
            :to="`/experiments/${row.id}`"
            :data-test="`experiment-view-${row.id}`"
          >
            {{ t("experiments.list.viewDetail") }}
          </RouterLink>
        </div>
      </template>
    </DataTable>

    <ElDrawer
      v-model="layerDrawerVisible"
      :title="t('experiments.list.layersTitle')"
      size="460px"
    >
      <div class="sl-stack" data-test="experiment-layers-panel">
        <p class="sl-card__description">{{ t("experiments.list.layersDescription") }}</p>

        <div class="sl-stack">
          <div
            v-for="layer in layersState.data.value"
            :key="layer.id"
            class="sl-card sl-stack"
            :data-test="`experiment-layer-row-${layer.id}`"
          >
            <strong>{{ layer.name }}</strong>
            <span v-if="layer.description" class="sl-field__hint">{{ layer.description }}</span>
            <span class="sl-field__hint">
              {{ t("experiments.list.layerSaltValue") }}:
              <code>{{ layer.salt }}</code>
            </span>
          </div>
          <p v-if="!layersState.loading.value && layersState.data.value.length === 0">
            {{ t("experiments.list.layersEmpty") }}
          </p>
        </div>

        <section class="sl-card sl-stack">
          <h2 class="sl-card__title">{{ t("experiments.list.layerCreateAction") }}</h2>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("experiments.list.layerName") }}</span>
            <input
              v-model="layerForm.name"
              class="sl-input"
              :placeholder="t('experiments.list.layerNamePlaceholder')"
              data-test="experiment-layer-name"
            />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("experiments.list.layerDescription") }}</span>
            <textarea
              v-model="layerForm.description"
              class="sl-textarea"
              :placeholder="t('experiments.list.layerDescriptionPlaceholder')"
              data-test="experiment-layer-description"
            />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("experiments.list.layerSalt") }}</span>
            <input
              v-model="layerForm.salt"
              class="sl-input"
              :placeholder="t('experiments.list.layerSaltPlaceholder')"
              data-test="experiment-layer-salt"
            />
            <span class="sl-field__hint">{{ t("experiments.list.layerSaltHint") }}</span>
          </label>
          <p v-if="layerError" class="sl-form-error" role="alert" data-test="experiment-layer-error">
            {{ layerError }}
          </p>
          <ElButton
            type="primary"
            :loading="layerCreating"
            data-test="experiment-layer-submit"
            @click="createLayer"
          >
            {{
              layerCreating
                ? t("experiments.list.layerCreating")
                : t("experiments.list.layerCreateAction")
            }}
          </ElButton>
        </section>
      </div>
    </ElDrawer>
  </div>
</template>
