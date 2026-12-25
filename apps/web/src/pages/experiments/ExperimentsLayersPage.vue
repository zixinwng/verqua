<script setup lang="ts">
import { ElButton, ElDialog, ElMessage } from "element-plus";
import { onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  experimentsApi,
  type ExperimentLayer,
  type ExperimentLayerOccupancy,
  type LayerOccupancySegment,
} from "../../api/client";
import ExperimentsCenterTabs from "../../components/experiments/ExperimentsCenterTabs.vue";
import { useAsyncData } from "../../composables/useAsyncData";
import { useProjectStore } from "../../stores/project";
import AppButton from "../../ui-kit/AppButton.vue";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import { joinWithSeparator } from "../../utils/separator";

const { t } = useI18n();
const projectStore = useProjectStore();

const occupancyByLayer = ref<Record<string, ExperimentLayerOccupancy | null>>({});
const occupancyErrors = ref<Record<string, boolean>>({});

const layersState = useAsyncData(async () => {
  const projectId = projectStore.activeProjectId;
  const query = projectId ? { project_id: projectId } : {};
  const layers = await experimentsApi.listLayers(query);
  const nextOccupancy: Record<string, ExperimentLayerOccupancy | null> = {};
  const nextErrors: Record<string, boolean> = {};
  await Promise.all(
    layers.map(async (layer) => {
      try {
        const occupancy = await experimentsApi.getLayerOccupancy(layer.id, query);
        nextOccupancy[layer.id] =
          occupancy && Array.isArray(occupancy.segments) && Array.isArray(occupancy.experiments)
            ? occupancy
            : null;
      } catch {
        nextOccupancy[layer.id] = null;
        nextErrors[layer.id] = true;
      }
    }),
  );
  occupancyByLayer.value = nextOccupancy;
  occupancyErrors.value = nextErrors;
  return layers;
}, [] as ExperimentLayer[]);

const createDialogVisible = ref(false);
const layerCreating = ref(false);
const layerError = ref("");
const layerForm = reactive({ name: "", description: "", salt: "" });

function resetLayerForm() {
  layerForm.name = "";
  layerForm.description = "";
  layerForm.salt = "";
  layerError.value = "";
}

function openCreateDialog() {
  resetLayerForm();
  createDialogVisible.value = true;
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
    await experimentsApi.createLayer({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      name,
      ...(description ? { description } : {}),
      ...(salt ? { salt } : {}),
    });
    resetLayerForm();
    createDialogVisible.value = false;
    ElMessage.success(t("experiments.list.layerCreated"));
    await layersState.run();
  } catch {
    layerError.value = t("experiments.list.layerCreateFailed");
  } finally {
    layerCreating.value = false;
  }
}

function occupancyOf(layerId: string): ExperimentLayerOccupancy | null {
  return occupancyByLayer.value[layerId] ?? null;
}

function runningCount(layerId: string): number {
  const occupancy = occupancyOf(layerId);
  if (!occupancy) return 0;
  return occupancy.experiments.filter((item) => item.status === "running").length;
}

function occupiedBuckets(occupancy: ExperimentLayerOccupancy): number {
  const segmentBuckets = occupancy.segments
    .filter((segment) => segment.kind === "occupied")
    .reduce((sum, segment) => sum + Math.max(0, segment.end - segment.start), 0);
  if (segmentBuckets > 0) return segmentBuckets;
  return occupancy.experiments.reduce(
    (sum, experiment) => sum + Math.max(0, experiment.range_end - experiment.range_start),
    0,
  );
}

function occupancyPercent(occupancy: ExperimentLayerOccupancy): number {
  const total = occupancy.total_buckets > 0 ? occupancy.total_buckets : 10000;
  const ratio = (occupiedBuckets(occupancy) / total) * 100;
  return Math.min(100, Math.max(0, Math.round(ratio)));
}

function segmentWidth(occupancy: ExperimentLayerOccupancy, segment: LayerOccupancySegment): string {
  const total = occupancy.total_buckets > 0 ? occupancy.total_buckets : 10000;
  const width = Math.max(0, segment.end - segment.start);
  return `${(width / total) * 100}%`;
}

function segmentTitle(segment: LayerOccupancySegment): string {
  return joinWithSeparator([
    `${(segment.end - segment.start) / 100}%`,
    `${segment.start}-${segment.end}`,
    segment.experiment_name,
    segment.status,
  ]);
}

watch(
  () => projectStore.activeProjectId,
  () => {
    occupancyByLayer.value = {};
    occupancyErrors.value = {};
    void layersState.run();
  },
);

onMounted(async () => {
  await layersState.run();
});
</script>

<template>
  <div class="sl-stack" data-test="experiment-layers-page">
    <PageHeader
      :eyebrow="t('uxStandards.experiments.layersPageEyebrow')"
      :title="t('uxStandards.experiments.layersPageTitle')"
      :subtitle="t('uxStandards.experiments.layersPageSubtitle')"
    >
      <template #actions>
        <AppButton
          variant="primary"
          test-id="experiment-layers-create-open"
          @click="openCreateDialog"
        >
          {{ t("ux.experiments.layers.createAction") }}
        </AppButton>
      </template>
    </PageHeader>

    <ExperimentsCenterTabs />

    <section class="sl-card" data-test="experiment-layers-panel">
      <div v-if="layersState.loading.value" class="sl-field__hint" role="status">
        {{ t("common.loading") }}
      </div>
      <ErrorState
        v-else-if="layersState.error.value"
        :title="t('common.loadingFailed')"
        :description="t('uxStandards.experiments.layersLoadFailed')"
        :retry-label="t('common.retry')"
        @retry="layersState.run"
      />
      <EmptyState
        v-else-if="layersState.data.value.length === 0"
        :title="t('experiments.list.layersEmpty')"
        test-id="experiment-layers-empty"
      />
      <div v-else class="sl-table-wrap">
        <table class="sl-table experiment-layers-table">
          <thead>
            <tr>
              <th class="experiment-layers-table__name">
                {{ t("uxStandards.experiments.layersColName") }}
              </th>
              <th class="experiment-layers-table__description">
                {{ t("uxStandards.experiments.layersColDescription") }}
              </th>
              <th class="experiment-layers-table__salt">
                {{ t("uxStandards.experiments.layersColSalt") }}
              </th>
              <th class="experiment-layers-table__running">
                {{ t("uxStandards.experiments.layersColRunning") }}
              </th>
              <th class="experiment-layers-table__occupancy">
                {{ t("uxStandards.experiments.layersColOccupancy") }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="layer in layersState.data.value"
              :key="layer.id"
              :data-test="`experiment-layer-row-${layer.id}`"
            >
              <td class="experiment-layers-table__name">
                <strong>{{ layer.name }}</strong>
              </td>
              <td class="experiment-layers-table__description">
                {{ layer.description || "—" }}
              </td>
              <td class="experiment-layers-table__salt">
                <code>{{ layer.salt || "—" }}</code>
              </td>
              <td class="experiment-layers-table__running">
                {{ t("uxStandards.experiments.layersRunningCount", { count: runningCount(layer.id) }) }}
              </td>
              <td class="experiment-layers-table__occupancy">
                <div v-if="occupancyOf(layer.id)" class="experiment-layer-occupancy">
                  <div
                    class="experiment-occupancy-bar"
                    role="img"
                    :aria-label="t('uxStandards.experiments.layersColOccupancy')"
                  >
                    <span
                      v-for="(segment, index) in occupancyOf(layer.id)!.segments"
                      :key="`${segment.start}-${segment.end}-${index}`"
                      class="experiment-occupancy-bar__segment"
                      :class="`experiment-occupancy-bar__segment--${segment.kind}`"
                      :style="{ width: segmentWidth(occupancyOf(layer.id)!, segment) }"
                      :title="segmentTitle(segment)"
                    />
                  </div>
                  <span class="sl-field__hint">
                    {{
                      t("uxStandards.experiments.layersOccupancySummary", {
                        occupied: occupancyPercent(occupancyOf(layer.id)!),
                        experiments: occupancyOf(layer.id)!.experiments.length,
                      })
                    }}
                  </span>
                </div>
                <span v-else-if="occupancyErrors[layer.id]" class="sl-field__hint">
                  {{ t("uxStandards.experiments.layersOccupancyFailed") }}
                </span>
                <span v-else class="sl-field__hint">
                  {{ t("uxStandards.experiments.layersOccupancyEmpty") }}
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <ElDialog
      v-model="createDialogVisible"
      :title="t('uxStandards.experiments.layersCreateTitle')"
      width="480px"
    >
      <div class="sl-stack" data-test="experiment-layers-create-dialog">
        <p class="sl-field__hint">
          {{ t("uxStandards.experiments.layersCreateHint") }}
        </p>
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
        <p
          v-if="layerError"
          class="sl-form-error"
          role="alert"
          data-test="experiment-layer-error"
        >
          {{ layerError }}
        </p>
        <div class="sl-toolbar">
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
          <ElButton data-test="experiment-layer-cancel" @click="createDialogVisible = false">
            {{ t("common.cancel") }}
          </ElButton>
        </div>
      </div>
    </ElDialog>
  </div>
</template>

<style scoped>
.experiment-layers-table {
  min-width: 880px;
}

.experiment-layers-table__name {
  width: 220px;
  min-width: 180px;
}

.experiment-layers-table__description {
  width: 280px;
  min-width: 220px;
  max-width: 420px;
}

.experiment-layers-table__salt {
  width: 190px;
}

.experiment-layers-table__running {
  width: 150px;
  white-space: nowrap;
}

.experiment-layers-table__occupancy {
  width: 300px;
  min-width: 240px;
}

.experiment-layer-occupancy {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.experiment-occupancy-bar {
  display: flex;
  width: 100%;
  height: 10px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--surface-muted);
  border: 1px solid var(--line);
}

.experiment-occupancy-bar__segment {
  display: block;
  height: 100%;
}

.experiment-occupancy-bar__segment--occupied {
  background: var(--warning, #f59e0b);
}

.experiment-occupancy-bar__segment--free {
  background: var(--success, #10b981);
}
</style>
