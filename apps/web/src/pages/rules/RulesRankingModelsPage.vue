<script setup lang="ts">
import {
  ElButton,
  ElDropdownItem,
  ElMessage,
  ElMessageBox,
  ElTabPane,
  ElTable,
  ElTableColumn,
  ElTabs,
} from "element-plus";
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import {
  rankingApi,
  type RankingEndpoint,
  type RankingModel,
} from "../../api/ranking";
import RankingDatasetExportDialog from "../../components/ranking/RankingDatasetExportDialog.vue";
import RankingDeployWizardDialog from "../../components/ranking/RankingDeployWizardDialog.vue";
import RankingEndpointOrOnnxDialog from "../../components/ranking/RankingEndpointOrOnnxDialog.vue";
import RankingTrainWizardDialog from "../../components/ranking/RankingTrainWizardDialog.vue";
import { useProjectStore } from "../../stores/project";
import EmptyState from "../../ui-kit/EmptyState.vue";
import MetricTile from "../../ui-kit/MetricTile.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import RowActionsMenu from "../../ui-kit/RowActionsMenu.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const projectStore = useProjectStore();

const projectId = computed(() => projectStore.activeProjectId ?? "");
const activeTab = ref<"models" | "endpoints">(
  route.query.tab === "endpoints" ? "endpoints" : "models",
);

const models = ref<RankingModel[]>([]);
const endpoints = ref<RankingEndpoint[]>([]);
const loading = ref(false);

const trainDialogOpen = ref(false);
const registerDialogOpen = ref(false);
const registerInitialTab = ref<"endpoint" | "onnx">("endpoint");
const registerInitialModelId = ref("");
const editingEndpoint = ref<RankingEndpoint | null>(null);
const exportDialogOpen = ref(false);
const deployDialogOpen = ref(false);
const deployTarget = ref<RankingEndpoint | null>(null);
const initialClusterId = ref("");

const activeEndpoints = computed(() =>
  endpoints.value.filter((endpoint) => endpoint.status === "active"),
);
const healthyEndpointCount = computed(
  () => endpoints.value.filter((endpoint) => endpoint.last_health_status === "healthy").length,
);
const averageLatencyLabel = computed(() => {
  const latencies = endpoints.value
    .map((endpoint) => endpoint.last_latency_ms)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  if (latencies.length === 0) return "—";
  const average = Math.round(latencies.reduce((sum, value) => sum + value, 0) / latencies.length);
  return t("rankingModels.kpi.latencyValue", { ms: average });
});
const modelById = computed(() => new Map(models.value.map((model) => [model.id, model])));
const boundEndpointsByModel = computed(() => {
  const map = new Map<string, RankingEndpoint[]>();
  for (const endpoint of endpoints.value) {
    if (!endpoint.bound_model_id) continue;
    const list = map.get(endpoint.bound_model_id) ?? [];
    list.push(endpoint);
    map.set(endpoint.bound_model_id, list);
  }
  return map;
});

async function loadAll() {
  if (!projectId.value) return;
  loading.value = true;
  try {
    const [m, e] = await Promise.all([
      rankingApi.listModels(projectId.value),
      rankingApi.listEndpoints(projectId.value),
    ]);
    models.value = m;
    endpoints.value = e;
  } catch {
    models.value = [];
    endpoints.value = [];
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void loadAll();
  const cluster = typeof route.query.cluster_id === "string" ? route.query.cluster_id : "";
  initialClusterId.value = cluster;
  if (route.query.action === "train") {
    trainDialogOpen.value = true;
  } else if (route.query.action === "export") {
    exportDialogOpen.value = true;
  }
});

watch(projectId, () => {
  void loadAll();
});

function openCreateEndpoint() {
  editingEndpoint.value = null;
  registerInitialModelId.value = "";
  registerInitialTab.value = "endpoint";
  registerDialogOpen.value = true;
}

function openEditEndpoint(ep: RankingEndpoint) {
  editingEndpoint.value = ep;
  registerInitialModelId.value = "";
  registerInitialTab.value = "endpoint";
  registerDialogOpen.value = true;
}

function openDeployForModel(model: RankingModel) {
  editingEndpoint.value = null;
  registerInitialModelId.value = model.id;
  registerInitialTab.value = "endpoint";
  registerDialogOpen.value = true;
}

function boundModelLabel(endpoint: RankingEndpoint): string {
  if (!endpoint.bound_model_id) return "";
  const model = modelById.value.get(endpoint.bound_model_id);
  if (!model) return endpoint.bound_version_id ?? endpoint.bound_model_id;
  return model.latest_version?.version ?? endpoint.bound_version_id ?? "—";
}

function openDeploy(ep: RankingEndpoint) {
  deployTarget.value = ep;
  deployDialogOpen.value = true;
}

async function testEndpoint(ep: RankingEndpoint) {
  try {
    const res = await rankingApi.testEndpoint(ep.id);
    if (res.status === "healthy") {
      ElMessage.success(t("rankingModels.deployWizard.testPassed"));
    } else {
      ElMessage.warning(t("rankingModels.deployWizard.testFailed"));
    }
    await loadAll();
  } catch {
    ElMessage.error(t("rankingModels.deployWizard.testFailed"));
  }
}

async function toggleEndpoint(ep: RankingEndpoint) {
  const nextStatus = ep.status === "active" ? "inactive" : "active";
  await rankingApi.updateEndpoint(ep.id, { status: nextStatus });
  await loadAll();
}

async function removeEndpoint(ep: RankingEndpoint) {
  try {
    await ElMessageBox.confirm(
      t("rankingModels.confirmDeleteEndpoint", { name: ep.name }),
      t("rankingModels.actions.delete"),
      { type: "warning" },
    );
    await rankingApi.deleteEndpoint(ep.id);
    ElMessage.success(t("rankingModels.deleted"));
    await loadAll();
  } catch {
    // cancelled
  }
}

async function removeModel(model: RankingModel) {
  try {
    await ElMessageBox.confirm(
      t("rankingModels.confirmDeleteModel", { name: model.name }),
      t("rankingModels.actions.delete"),
      { type: "warning" },
    );
    await rankingApi.deleteModel(model.id);
    ElMessage.success(t("rankingModels.deleted"));
    await loadAll();
  } catch {
    // cancelled
  }
}

function healthTone(status: string | null): StatusTone {
  if (status === "healthy") return "success";
  if (status === "degraded") return "warning";
  if (status === "unhealthy") return "danger";
  return "neutral";
}

function healthLabel(status: string | null): string {
  if (status === "healthy") return t("rankingModels.endpointsTable.healthy");
  if (status === "degraded") return t("rankingModels.endpointsTable.degraded");
  if (status === "unhealthy") return t("rankingModels.endpointsTable.unhealthy");
  return t("rankingModels.endpointsTable.unchecked");
}

function sourceLabel(source: RankingModel["source_type"] | undefined): string {
  if (!source) return "—";
  return t(`rankingModels.sources.${source}`);
}

function modeLabel(mode: RankingEndpoint["provider_mode"] | undefined): string {
  if (!mode) return "—";
  return t(`rankingModels.modes.${mode}`);
}

function objectiveLabel(obj: string | undefined): string {
  if (!obj) return "—";
  const key = `rankingModels.objectives.${obj}`;
  const val = t(key);
  return val === key ? obj : val;
}
</script>

<template>
  <div class="sl-stack" data-test="rules-ranking-models-page">
    <PageHeader
      :eyebrow="t('nav.top.governance')"
      :title="t('nav.sidebar.rules.models')"
      :subtitle="t('rankingModels.subtitle')"
    >
      <template #actions>
        <div class="sl-inline sl-wrap">
          <ElButton
            data-test="ranking-export-dataset-btn"
            @click="exportDialogOpen = true"
          >
            {{ t("rankingModels.actions.exportDataset") }}
          </ElButton>
          <ElButton
            data-test="ranking-register-btn"
            @click="openCreateEndpoint"
          >
            {{ t("rankingModels.actions.registerOrUpload") }}
          </ElButton>
          <ElButton
            type="primary"
            data-test="ranking-train-btn"
            @click="trainDialogOpen = true"
          >
            {{ t("rankingModels.actions.trainAutoLtr") }}
          </ElButton>
        </div>
      </template>
    </PageHeader>

    <section class="kpi-grid" data-test="ranking-kpi-row">
      <MetricTile :label="t('rankingModels.kpi.models')" :value="String(models.length)" />
      <MetricTile
        :label="t('rankingModels.kpi.endpoints')"
        :value="String(activeEndpoints.length)"
      />
      <MetricTile
        :label="t('rankingModels.kpi.healthy')"
        :value="String(healthyEndpointCount)"
      />
      <MetricTile
        :label="t('rankingModels.kpi.avgLatency')"
        :value="averageLatencyLabel"
      />
    </section>

    <section class="sl-card">
      <ElTabs v-model="activeTab" data-test="ranking-models-tabs">
        <ElTabPane :label="t('rankingModels.tabs.models')" name="models">
          <EmptyState
            v-if="!loading && models.length === 0"
            :title="t('rankingModels.modelsTable.emptyTitle')"
            :description="t('rankingModels.modelsTable.emptyDesc')"
          />
          <ElTable v-else :data="models" v-loading="loading" data-test="ranking-models-table">
            <ElTableColumn :label="t('rankingModels.modelsTable.name')" min-width="200">
              <template #default="{ row }">
                <router-link :to="`/rules/models/${row.id}`" class="model-link">
                  {{ row.name }}
                </router-link>
                <div class="sl-muted mono-slug">{{ row.slug }}</div>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('rankingModels.modelsTable.source')" width="130">
              <template #default="{ row }">
                <StatusBadge
                  :label="sourceLabel(row.source_type)"
                  :tone="row.source_type === 'auto_ltr' ? 'accent' : 'info'"
                />
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('rankingModels.modelsTable.framework')" width="120">
              <template #default="{ row }">
                <StatusBadge :label="row.framework" tone="neutral" />
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('rankingModels.modelsTable.objective')" width="150">
              <template #default="{ row }">
                <span>{{ objectiveLabel(row.objective_preset) }}</span>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('rankingModels.modelsTable.ndcg')" width="170">
              <template #default="{ row }">
                <template v-if="row.latest_version?.metrics?.ndcg_10 !== undefined">
                  <strong>{{ Number(row.latest_version.metrics.ndcg_10).toFixed(4) }}</strong>
                  <span
                    v-if="row.latest_version.metrics.baseline_ndcg_10 !== undefined"
                    class="sl-muted ndcg-base"
                  >
                    {{
                      t("rankingModels.modelsTable.baselineCompare", {
                        base: Number(row.latest_version.metrics.baseline_ndcg_10).toFixed(4),
                      })
                    }}
                  </span>
                </template>
                <span v-else class="sl-muted">{{ t("rankingModels.modelsTable.noMetrics") }}</span>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('rankingModels.modelsTable.activeVersion')" width="120">
              <template #default="{ row }">
                <span class="mono-slug">{{ row.latest_version?.version ?? "—" }}</span>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('rankingModels.modelsTable.deployment')" min-width="200">
              <template #default="{ row }">
                <div
                  v-if="boundEndpointsByModel.get(row.id)?.length"
                  class="sl-stack deployment-list"
                >
                  <div
                    v-for="endpoint in boundEndpointsByModel.get(row.id)"
                    :key="endpoint.id"
                    class="sl-inline sl-wrap"
                  >
                    <StatusBadge
                      :label="healthLabel(endpoint.last_health_status)"
                      :tone="healthTone(endpoint.last_health_status)"
                    />
                    <span>{{ endpoint.name }}</span>
                  </div>
                </div>
                <div v-else class="sl-inline sl-wrap">
                  <span class="sl-muted">{{ t("rankingModels.modelsTable.notDeployed") }}</span>
                  <ElButton
                    size="small"
                    text
                    type="primary"
                    :data-test="`ranking-model-deploy-${row.id}`"
                    @click="openDeployForModel(row as RankingModel)"
                  >
                    {{ t("rankingModels.modelsTable.deployNow") }}
                  </ElButton>
                </div>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('rankingModels.modelsTable.actions')" width="180" fixed="right">
              <template #default="{ row }">
                <div class="sl-table-actions">
                  <ElButton
                    size="small"
                    text
                    type="primary"
                    @click="router.push(`/rules/models/${row.id}`)"
                  >
                    {{ t("rankingModels.actions.viewDetail") }}
                  </ElButton>
                  <ElButton size="small" text type="danger" @click="removeModel(row as RankingModel)">
                    {{ t("rankingModels.actions.delete") }}
                  </ElButton>
                </div>
              </template>
            </ElTableColumn>
          </ElTable>
        </ElTabPane>

        <ElTabPane :label="t('rankingModels.tabs.endpoints')" name="endpoints">
          <EmptyState
            v-if="!loading && endpoints.length === 0"
            :title="t('rankingModels.endpointsTable.emptyTitle')"
            :description="t('rankingModels.endpointsTable.emptyDesc')"
          />
          <ElTable v-else :data="endpoints" v-loading="loading" data-test="ranking-endpoints-table">
            <ElTableColumn :label="t('rankingModels.endpointsTable.name')" min-width="200">
              <template #default="{ row }">
                <div><strong>{{ row.name }}</strong></div>
                <div class="sl-muted mono-slug">{{ row.slug }} · {{ row.endpoint_url }}</div>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('rankingModels.endpointsTable.stage')" width="100">
              <template #default="{ row }">
                <StatusBadge :label="row.stage_kind" tone="info" />
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('rankingModels.endpointsTable.mode')" width="160">
              <template #default="{ row }">
                <span>{{ modeLabel(row.provider_mode) }}</span>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('rankingModels.endpointsTable.health')" width="120">
              <template #default="{ row }">
                <StatusBadge
                  :label="healthLabel(row.last_health_status)"
                  :tone="healthTone(row.last_health_status)"
                />
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('rankingModels.endpointsTable.latency')" width="100">
              <template #default="{ row }">
                <span v-if="row.last_latency_ms !== null">
                  {{ t("rankingModels.endpointsTable.latencyValue", { ms: row.last_latency_ms }) }}
                </span>
                <span v-else class="sl-muted">—</span>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('rankingModels.endpointsTable.boundModel')" min-width="200">
              <template #default="{ row }">
                <template v-if="row.bound_model_id">
                  <router-link
                    v-if="modelById.get(row.bound_model_id)"
                    :to="`/rules/models/${row.bound_model_id}`"
                    class="model-link"
                  >
                    {{ modelById.get(row.bound_model_id)?.name }}
                  </router-link>
                  <span v-else class="mono-slug">{{ row.bound_model_id }}</span>
                  <div class="sl-muted mono-slug">{{ boundModelLabel(row as RankingEndpoint) }}</div>
                </template>
                <span v-else class="sl-muted">{{ t("rankingModels.endpointsTable.unbound") }}</span>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('rankingModels.endpointsTable.timeoutPolicy')" width="190">
              <template #default="{ row }">
                <StatusBadge
                  :label="
                    t('rankingModels.endpointsTable.timeoutPolicyValue', {
                      ms: row.timeout_ms,
                      policy:
                        row.failure_policy === 'fail_open'
                          ? t('rankingModels.endpointsTable.failOpen')
                          : t('rankingModels.endpointsTable.required'),
                    })
                  "
                  :tone="row.failure_policy === 'fail_open' ? 'success' : 'warning'"
                />
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('rankingModels.endpointsTable.status')" width="100">
              <template #default="{ row }">
                <StatusBadge
                  :label="
                    row.status === 'active'
                      ? t('rankingModels.endpointsTable.active')
                      : t('rankingModels.endpointsTable.inactive')
                  "
                  :tone="row.status === 'active' ? 'success' : 'neutral'"
                />
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('rankingModels.endpointsTable.actions')" width="300" fixed="right">
              <template #default="{ row }">
                <div class="sl-table-actions">
                  <ElButton size="small" @click="openDeploy(row as RankingEndpoint)">
                    {{ t("rankingModels.actions.deployWizard") }}
                  </ElButton>
                  <ElButton size="small" @click="testEndpoint(row as RankingEndpoint)">
                    {{ t("rankingModels.actions.testConnection") }}
                  </ElButton>
                  <RowActionsMenu :test-id="`ranking-endpoint-more-${row.id}`">
                    <ElDropdownItem @click="openEditEndpoint(row as RankingEndpoint)">
                      {{ t("rankingModels.actions.edit") }}
                    </ElDropdownItem>
                    <ElDropdownItem @click="toggleEndpoint(row as RankingEndpoint)">
                      {{
                        row.status === "active"
                          ? t("rankingModels.actions.disable")
                          : t("rankingModels.actions.enable")
                      }}
                    </ElDropdownItem>
                    <ElDropdownItem
                      divided
                      class="is-danger"
                      @click="removeEndpoint(row as RankingEndpoint)"
                    >
                      {{ t("rankingModels.actions.delete") }}
                    </ElDropdownItem>
                  </RowActionsMenu>
                </div>
              </template>
            </ElTableColumn>
          </ElTable>
        </ElTabPane>
      </ElTabs>
    </section>

    <RankingTrainWizardDialog
      v-model="trainDialogOpen"
      :project-id="projectId"
      :initial-cluster-id="initialClusterId"
      @started="loadAll"
    />
    <RankingEndpointOrOnnxDialog
      v-model="registerDialogOpen"
      :project-id="projectId"
      :editing-endpoint="editingEndpoint"
      :initial-tab="registerInitialTab"
      :initial-model-id="registerInitialModelId"
      @saved="loadAll"
    />
    <RankingDatasetExportDialog
      v-model="exportDialogOpen"
      :project-id="projectId"
      :initial-cluster-id="initialClusterId"
    />
    <RankingDeployWizardDialog
      v-model="deployDialogOpen"
      :endpoint="deployTarget"
      @tested="loadAll"
    />
  </div>
</template>

<style scoped>
.model-link {
  font-weight: 500;
  color: var(--accent);
  text-decoration: none;
}
.mono-slug {
  font-family: var(--font-mono);
  font-size: 12px;
}
.ndcg-base {
  display: block;
  font-size: 12px;
}
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 12px;
}
.deployment-list {
  gap: 6px;
}
</style>
