<script setup lang="ts">
import { ElAlert, ElButton, ElMessage, ElProgress, ElTabPane, ElTable, ElTableColumn, ElTabs } from "element-plus";;
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { copyTextToClipboard } from "../../utils/clipboard";
import { RouterLink, useRoute, useRouter } from "vue-router";
import {
  rankingApi,
  type RankingBoundPipeline,
  type RankingEndpoint,
  type RankingModel,
  type RankingModelVersion,
  type RankingTrainingJob,
} from "../../api/ranking";
import RankingDeployWizardDialog from "../../components/ranking/RankingDeployWizardDialog.vue";
import RankingEndpointOrOnnxDialog from "../../components/ranking/RankingEndpointOrOnnxDialog.vue";
import RankingTrainWizardDialog from "../../components/ranking/RankingTrainWizardDialog.vue";
import MetricTile from "../../ui-kit/MetricTile.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { BreadcrumbItem, StatusTone } from "../../ui-kit/types";
import { formatTime } from "../../utils/format";

const TRAINER_DOCKER_COMMAND = "docker run ghcr.io/verqua/verqua-trainer:latest";
const ACTIVE_JOB_STATUSES = new Set(["queued", "exporting", "training", "evaluating"]);

const { t, te } = useI18n();
const route = useRoute();
const router = useRouter();

const MODEL_TABS = ["overview", "versions", "jobs", "bindings"] as const;
type ModelDetailTab = (typeof MODEL_TABS)[number];

function parseModelTab(value: unknown): ModelDetailTab {
  const raw = Array.isArray(value) ? value[0] : value;
  return MODEL_TABS.includes(raw as ModelDetailTab) ? (raw as ModelDetailTab) : "overview";
}

const activeTab = ref<ModelDetailTab>(parseModelTab(route.query.tab));

watch(
  () => route.query.tab,
  (next) => {
    const parsed = parseModelTab(next);
    if (activeTab.value !== parsed) activeTab.value = parsed;
  },
);

watch(activeTab, (next) => {
  const current = Array.isArray(route.query.tab) ? route.query.tab[0] : route.query.tab;
  if (current === next || (next === "overview" && !current)) return;
  void router.replace({
    query: { ...route.query, tab: next },
  });
});

const modelId = computed(() => String(route.params.id ?? ""));
const loading = ref(false);
const model = ref<RankingModel | null>(null);
const versions = ref<RankingModelVersion[]>([]);
const jobs = ref<RankingTrainingJob[]>([]);
const boundEndpoints = ref<RankingEndpoint[]>([]);
const boundPipelines = ref<RankingBoundPipeline[]>([]);
const trainerConfigured = ref<boolean | null>(null);

const trainDialogOpen = ref(false);
const deployDialogOpen = ref(false);
const deployTargetEndpoint = ref<RankingEndpoint | null>(null);
const bindDialogOpen = ref(false);
const activatingId = ref("");
const downloadingId = ref("");
const testingEndpointId = ref("");
let pollTimer: ReturnType<typeof setInterval> | null = null;
let pollTicks = 0;
const MAX_POLL_TICKS = 200;

const breadcrumbs = computed<BreadcrumbItem[]>(() => [
  { label: t("nav.sidebar.rules.models"), to: "/rules/models" },
  { label: model.value?.name ?? t("rankingModels.detail.title") },
]);

const activeVersion = computed<RankingModelVersion | null>(() => {
  if (!versions.value.length) return null;
  return (
    versions.value.find((v) => v.id === model.value?.active_version_id) ??
    versions.value[0] ??
    null
  );
});

const metrics = computed(() => activeVersion.value?.metrics ?? {});
const featureImportances = computed(() => {
  const list = metrics.value.feature_importances;
  if (!Array.isArray(list)) return [];
  return list.slice(0, 15);
});
const maxImportance = computed(() =>
  Math.max(...featureImportances.value.map((f) => Number(f.importance) || 0), 0.001),
);
const hasActiveJobs = computed(() =>
  jobs.value.some((job) => ACTIVE_JOB_STATUSES.has(job.status)),
);

async function loadDetail(options: { silent?: boolean } = {}) {
  if (!modelId.value) return;
  if (!options.silent) loading.value = true;
  try {
    const res = await rankingApi.getModelDetail(modelId.value);
    model.value = res.item;
    versions.value = res.versions;
    jobs.value = res.training_jobs;
    boundEndpoints.value = res.bound_endpoints;
    boundPipelines.value = res.bound_pipelines ?? [];
    trainerConfigured.value =
      typeof res.trainer_configured === "boolean" ? res.trainer_configured : null;
  } finally {
    if (!options.silent) loading.value = false;
  }
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function syncPolling(active: boolean) {
  if (active && !pollTimer) {
    pollTicks = 0;
    pollTimer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      pollTicks += 1;
      if (pollTicks > MAX_POLL_TICKS) {
        stopPolling();
        return;
      }
      void loadDetail({ silent: true });
    }, 5000);
  } else if (!active) {
    stopPolling();
  }
}

watch(hasActiveJobs, (active) => syncPolling(active));

onMounted(async () => {
  await loadDetail();
  syncPolling(hasActiveJobs.value);
});

onBeforeUnmount(stopPolling);

function launchExperiment() {
  const preferredPipeline = boundPipelines.value[0];
  const params: Record<string, string> = {
    create: "1",
    model_id: modelId.value,
  };
  if (model.value?.project_id) params.project_id = model.value.project_id;
  if (model.value?.name) params.model_name = model.value.name;
  if (model.value?.slug) params.model_slug = model.value.slug;
  const endpoint = boundEndpoints.value[0];
  if (endpoint?.slug) params.endpoint_slug = endpoint.slug;
  if (preferredPipeline) {
    params.pipeline_profile = preferredPipeline.profile_slug;
    params.pipeline_version = preferredPipeline.pipeline_version;
  }
  void router.push({ path: "/experiments/list", query: params });
}

async function cancelJob(jobId: string) {
  await rankingApi.cancelTrainingJob(jobId);
  await loadDetail();
}

async function activateVersion(versionId: string) {
  if (!model.value || versionId === model.value.active_version_id) return;
  activatingId.value = versionId;
  try {
    await rankingApi.updateModel(model.value.id, { active_version_id: versionId });
    ElMessage.success(t("rankingModels.detail.activated"));
    await loadDetail();
  } catch (err) {
    ElMessage.error(
      err instanceof Error ? err.message : t("rankingModels.detail.activateFailed"),
    );
  } finally {
    activatingId.value = "";
  }
}

function artifactExtension(format: string): string {
  if (format === "onnx") return "onnx";
  if (format === "lightgbm_txt") return "txt";
  if (format === "catboost_cbm") return "cbm";
  return "json";
}

async function downloadArtifact(version: RankingModelVersion) {
  downloadingId.value = version.id;
  try {
    const blob = await rankingApi.downloadArtifact(version.id);
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const filename = `${model.value?.slug ?? model.value?.id ?? "model"}-${version.version}.${artifactExtension(version.artifact_format)}`;
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
    ElMessage.success(t("rankingModels.detail.artifactDownloaded"));
  } catch (err) {
    ElMessage.error(
      err instanceof Error ? err.message : t("rankingModels.detail.artifactDownloadFailed"),
    );
  } finally {
    downloadingId.value = "";
  }
}

function jobStatusLabel(status: string): string {
  if (!status) return "—";
  const key = `rankingModels.jobStatuses.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function jobStatusTone(status: string): StatusTone {
  if (status === "succeeded") return "success";
  if (status === "failed") return "danger";
  if (status === "cancelled") return "neutral";
  if (ACTIVE_JOB_STATUSES.has(status)) return "warning";
  return "info";
}

function openDeployWizard(endpoint?: RankingEndpoint | null) {
  deployTargetEndpoint.value = endpoint ?? boundEndpoints.value[0] ?? null;
  deployDialogOpen.value = true;
}

async function testEndpoint(endpoint: RankingEndpoint) {
  testingEndpointId.value = endpoint.id;
  try {
    const res = await rankingApi.testEndpoint(endpoint.id);
    ElMessage.success(
      t("rankingModels.detail.endpointTestPassed", {
        status: endpointHealthLabel(res.status),
      }),
    );
    await loadDetail({ silent: true });
  } catch (err) {
    ElMessage.error(
      err instanceof Error ? err.message : t("rankingModels.detail.endpointTestFailed"),
    );
  } finally {
    testingEndpointId.value = "";
  }
}

function sourceTypeLabel(sourceType?: string): string {
  if (!sourceType) return "—";
  const key = `rankingModels.sources.${sourceType}`;
  return te(key) ? t(key) : sourceType;
}

function objectiveLabel(preset?: string): string {
  if (!preset) return "—";
  const key = `rankingModels.objectives.${preset}`;
  return te(key) ? t(key) : preset;
}

function endpointModeLabel(mode?: string): string {
  if (!mode) return "—";
  const key = `rankingModels.modes.${mode}`;
  return te(key) ? t(key) : mode;
}

function endpointHealthLabel(status?: string | null): string {
  if (!status) return t("rankingModels.endpointsTable.unchecked");
  const key = `rankingModels.endpointsTable.${status}`;
  return te(key) ? t(key) : status;
}

function endpointHealthTone(status?: string | null): StatusTone {
  if (status === "healthy") return "success";
  if (status === "degraded") return "warning";
  if (status === "unhealthy") return "danger";
  return "neutral";
}

function failurePolicyLabel(policy?: string): string {
  return policy === "required"
    ? t("rankingModels.endpointsTable.required")
    : t("rankingModels.endpointsTable.failOpen");
}

function pipelineStatusTone(status?: string): StatusTone {
  if (status === "active") return "success";
  if (status === "published_experiment") return "warning";
  return "info";
}

async function copyCommand(command: string) {
  const ok = await copyTextToClipboard(command);
  if (ok) {
    ElMessage.success(t("rankingModels.actions.copied"));
  } else {
    ElMessage.info(command);
  }
}
</script>

<template>
  <div class="sl-stack" data-test="rules-ranking-model-detail-page">
    <PageHeader
      :eyebrow="t('nav.top.governance')"
      :breadcrumbs="breadcrumbs"
      :title="model?.name ?? t('rankingModels.detail.title')"
      :subtitle="model?.description ?? t('rankingModels.subtitle')"
      @navigate="router.push"
    >
      <template #actions>
        <div class="sl-inline sl-wrap">
          <ElButton
            v-if="boundEndpoints.length > 0"
            data-test="model-deploy-wizard-btn"
            @click="openDeployWizard(boundEndpoints[0])"
          >
            {{ t("rankingModels.actions.deployWizard") }}
          </ElButton>
          <ElButton
            v-else
            data-test="model-bind-endpoint-btn"
            :disabled="!model"
            @click="bindDialogOpen = true"
          >
            {{ t("rankingModels.detail.bindEndpoint") }}
          </ElButton>
          <ElButton
            data-test="model-launch-experiment-btn"
            @click="launchExperiment"
          >
            {{ t("rankingModels.actions.launchExperiment") }}
          </ElButton>
          <ElButton
            type="primary"
            data-test="model-start-training-btn"
            @click="trainDialogOpen = true"
          >
            {{ t("rankingModels.actions.startTraining") }}
          </ElButton>
        </div>
      </template>
    </PageHeader>

    <ElTabs v-model="activeTab" data-test="ranking-model-detail-tabs">
      <ElTabPane name="overview">
        <template #label>
          <span data-test="ranking-model-tab-overview">{{ t("rankingModels.detail.tabOverview") }}</span>
        </template>
        <div class="sl-stack">
          <section class="metrics-grid">
            <MetricTile
              :label="t('rankingModels.detail.ndcg5')"
              :value="metrics.ndcg_5 !== undefined ? Number(metrics.ndcg_5).toFixed(4) : '—'"
            />
            <MetricTile
              :label="t('rankingModels.detail.ndcg10')"
              :value="metrics.ndcg_10 !== undefined ? Number(metrics.ndcg_10).toFixed(4) : '—'"
              :hint="
                metrics.baseline_ndcg_10 !== undefined
                  ? t('rankingModels.modelsTable.baselineCompare', {
                      base: Number(metrics.baseline_ndcg_10).toFixed(4),
                    })
                  : undefined
              "
            />
            <MetricTile
              :label="t('rankingModels.detail.mrr')"
              :value="metrics.mrr !== undefined ? Number(metrics.mrr).toFixed(4) : '—'"
            />
            <MetricTile
              :label="t('rankingModels.detail.aucCtr')"
              :value="metrics.auc_ctr !== undefined ? Number(metrics.auc_ctr).toFixed(4) : '—'"
            />
            <MetricTile
              :label="t('rankingModels.detail.aucCvr')"
              :value="metrics.auc_cvr !== undefined ? Number(metrics.auc_cvr).toFixed(4) : '—'"
              data-test="model-auc-cvr"
            />
            <MetricTile
              :label="t('rankingModels.detail.gmvLift')"
              :value="
                metrics.expected_gmv_lift !== undefined
                  ? `${Number(metrics.expected_gmv_lift) >= 0 ? '+' : ''}${Number(metrics.expected_gmv_lift).toFixed(2)}%`
                  : '—'
              "
            />
          </section>

          <section v-if="model" class="sl-card sl-stack" data-test="model-config-summary">
            <h3>{{ t("rankingModels.detail.configTitle") }}</h3>
            <div class="sl-form-grid">
              <div class="sl-field">
                <span class="sl-field__label">{{ t("rankingModels.detail.configSlug") }}</span>
                <span class="mono-text">{{ model.slug }}</span>
              </div>
              <div class="sl-field">
                <span class="sl-field__label">{{ t("rankingModels.detail.configSource") }}</span>
                <span>{{ sourceTypeLabel(model.source_type) }}</span>
              </div>
              <div class="sl-field">
                <span class="sl-field__label">{{ t("rankingModels.detail.configFramework") }}</span>
                <span class="mono-text">{{ model.framework }}</span>
              </div>
              <div class="sl-field">
                <span class="sl-field__label">{{ t("rankingModels.detail.configObjective") }}</span>
                <span>{{ objectiveLabel(model.objective_preset) }}</span>
              </div>
              <div class="sl-field">
                <span class="sl-field__label">{{ t("rankingModels.detail.configActiveVersion") }}</span>
                <span class="mono-text">{{ activeVersion?.version ?? "—" }}</span>
              </div>
              <div class="sl-field">
                <span class="sl-field__label">{{ t("rankingModels.detail.configFeatures") }}</span>
                <span>{{ activeVersion?.feature_schema?.length ?? 0 }}</span>
              </div>
              <div class="sl-field">
                <span class="sl-field__label">{{ t("rankingModels.detail.configCreatedAt") }}</span>
                <span>{{ formatTime(model.created_at) }}</span>
              </div>
            </div>
          </section>

          <section class="sl-card">
            <h3>{{ t("rankingModels.detail.featuresTitle") }}</h3>
            <p v-if="featureImportances.length === 0" class="sl-muted">
              {{ t("rankingModels.detail.noFeatures") }}
            </p>
            <div v-else class="importance-list">
              <div
                v-for="feat in featureImportances"
                :key="feat.name"
                class="importance-row"
              >
                <span class="importance-label">{{ feat.label || feat.name }}</span>
                <div class="importance-bar-wrap">
                  <div
                    class="importance-bar"
                    :style="{ width: `${Math.round(((Number(feat.importance) || 0) / maxImportance) * 100)}%` }"
                  />
                </div>
                <span class="importance-val">{{ (Number(feat.importance) * 100).toFixed(1) }}%</span>
              </div>
            </div>
          </section>
        </div>
      </ElTabPane>

      <ElTabPane name="versions">
        <template #label>
          <span data-test="ranking-model-tab-versions">{{ t("rankingModels.detail.tabVersions") }}</span>
        </template>
        <section class="sl-card">
          <h3>{{ t("rankingModels.detail.versionsTitle") }}</h3>
          <ElTable :data="versions" v-loading="loading" data-test="model-versions-table">
            <ElTableColumn :label="t('rankingModels.detail.versionCol')" width="170">
              <template #default="{ row }">
                <div class="sl-inline sl-wrap">
                  <span class="mono-text">{{ row.version }}</span>
                  <StatusBadge
                    v-if="row.id === model?.active_version_id"
                    :label="t('rankingModels.detail.activeVersionBadge')"
                    tone="success"
                    data-test="model-version-active-badge"
                  />
                </div>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('rankingModels.detail.formatCol')" prop="artifact_format" width="140" />
            <ElTableColumn :label="t('rankingModels.detail.shaCol')" min-width="180">
              <template #default="{ row }">
                <span class="mono-text">{{ row.artifact_sha256 ? row.artifact_sha256.slice(0, 16) : "—" }}</span>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('rankingModels.detail.ndcg10')" width="110">
              <template #default="{ row }">
                {{ row.metrics?.ndcg_10 !== undefined ? Number(row.metrics.ndcg_10).toFixed(4) : "—" }}
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('rankingModels.detail.createdCol')" width="180">
              <template #default="{ row }">
                {{ formatTime(row.created_at) }}
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('rankingModels.detail.actionsCol')" min-width="210">
              <template #default="{ row }">
                <div class="sl-table-actions">
                  <ElButton
                    v-if="row.id !== model?.active_version_id"
                    size="small"
                    text
                    type="primary"
                    :loading="activatingId === row.id"
                    :data-test="`model-version-activate-${row.id}`"
                    @click="activateVersion(row.id)"
                  >
                    {{ t("rankingModels.detail.setActiveVersion") }}
                  </ElButton>
                  <ElButton
                    v-if="row.has_artifact_blob"
                    size="small"
                    text
                    :loading="downloadingId === row.id"
                    :data-test="`model-version-download-${row.id}`"
                    @click="downloadArtifact(row as RankingModelVersion)"
                  >
                    {{ t("rankingModels.detail.downloadArtifact") }}
                  </ElButton>
                </div>
              </template>
            </ElTableColumn>
          </ElTable>
        </section>
      </ElTabPane>

      <ElTabPane name="jobs">
        <template #label>
          <span data-test="ranking-model-tab-jobs">{{ t("rankingModels.detail.tabJobs") }}</span>
        </template>
        <section class="sl-card sl-stack">
          <h3>{{ t("rankingModels.detail.jobsTitle") }}</h3>
          <ElAlert
            v-if="trainerConfigured === false"
            type="info"
            :title="t('rankingModels.trainer.notConfiguredTitle')"
            show-icon
            :closable="false"
            data-test="model-trainer-alert"
          >
            <p class="trainer-alert__text">{{ t("rankingModels.trainer.notConfiguredDescription") }}</p>
            <div class="sl-inline sl-wrap trainer-alert__command">
              <span>{{ t("rankingModels.trainer.dockerCommandLabel") }}</span>
              <code class="command-code">{{ TRAINER_DOCKER_COMMAND }}</code>
              <ElButton
                size="small"
                data-test="model-trainer-copy-command"
                @click="copyCommand(TRAINER_DOCKER_COMMAND)"
              >
                {{ t("rankingModels.trainer.copyCommand") }}
              </ElButton>
            </div>
          </ElAlert>
          <ElTable :data="jobs" data-test="model-training-jobs-table">
            <ElTableColumn prop="id" label="ID" width="170" />
            <ElTableColumn :label="t('rankingModels.detail.jobStatus')" width="130">
              <template #default="{ row }">
                <StatusBadge
                  :label="jobStatusLabel(row.status)"
                  :tone="jobStatusTone(row.status)"
                />
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('rankingModels.detail.jobProgress')" width="180">
              <template #default="{ row }">
                <ElProgress :percentage="row.progress_pct" :stroke-width="8" />
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('rankingModels.detail.jobLogs')" min-width="260">
              <template #default="{ row }">
                <span class="mono-text">{{ row.logs_tail || "—" }}</span>
                <div v-if="row.error_message" class="job-error">
                  {{ t("rankingModels.detail.jobErrorLabel") }}: {{ row.error_message }}
                </div>
              </template>
            </ElTableColumn>
            <ElTableColumn width="110">
              <template #default="{ row }">
                <ElButton
                  v-if="['queued', 'exporting', 'training', 'evaluating'].includes(row.status)"
                  size="small"
                  text
                  type="danger"
                  @click="cancelJob(row.id)"
                >
                  {{ t("rankingModels.actions.cancelJob") }}
                </ElButton>
              </template>
            </ElTableColumn>
          </ElTable>
        </section>
      </ElTabPane>

      <ElTabPane name="bindings">
        <template #label>
          <span data-test="ranking-model-tab-bindings">{{ t("rankingModels.detail.tabBindings") }}</span>
        </template>
        <div class="sl-stack">
          <section class="sl-card sl-stack" data-test="model-bound-endpoints">
            <div class="sl-inline sl-wrap" style="justify-content: space-between; gap: 8px">
              <h3>{{ t("rankingModels.detail.boundEndpoints") }}</h3>
              <ElButton
                size="small"
                :disabled="!model"
                data-test="model-bindings-add-endpoint"
                @click="bindDialogOpen = true"
              >
                {{ t("rankingModels.detail.bindEndpoint") }}
              </ElButton>
            </div>
            <p v-if="boundEndpoints.length === 0" class="sl-muted">
              {{ t("rankingModels.detail.boundEndpointsEmpty") }}
            </p>
            <ElTable v-else :data="boundEndpoints" data-test="model-bound-endpoints-table">
              <ElTableColumn :label="t('rankingModels.endpointsTable.name')" min-width="150">
                <template #default="{ row }">
                  <div class="sl-stack" style="gap: 2px">
                    <strong>{{ row.name }}</strong>
                    <span class="sl-field__hint mono-text">{{ row.slug }}</span>
                  </div>
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('rankingModels.endpointsTable.mode')" min-width="150">
                <template #default="{ row }">
                  <span>{{ endpointModeLabel(row.provider_mode) }}</span>
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('rankingModels.detail.colEndpointUrl')" min-width="220">
                <template #default="{ row }">
                  <span class="mono-text">{{ row.endpoint_url }}</span>
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('rankingModels.endpointsTable.timeoutPolicy')" min-width="160">
                <template #default="{ row }">
                  <span>
                    {{
                      t("rankingModels.endpointsTable.timeoutPolicyValue", {
                        ms: row.timeout_ms,
                        policy: failurePolicyLabel(row.failure_policy),
                      })
                    }}
                  </span>
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('rankingModels.endpointsTable.health')" width="120">
                <template #default="{ row }">
                  <StatusBadge
                    :label="endpointHealthLabel(row.last_health_status)"
                    :tone="endpointHealthTone(row.last_health_status)"
                  />
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('rankingModels.endpointsTable.latency')" width="100">
                <template #default="{ row }">
                  {{
                    row.last_latency_ms !== null && row.last_latency_ms !== undefined
                      ? t("rankingModels.endpointsTable.latencyValue", { ms: row.last_latency_ms })
                      : "—"
                  }}
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('rankingModels.detail.actionsCol')" min-width="200">
                <template #default="{ row }">
                  <div class="sl-table-actions">
                    <ElButton
                      size="small"
                      text
                      type="primary"
                      @click="openDeployWizard(row as RankingEndpoint)"
                    >
                      {{ t("rankingModels.detail.deployWizardShort") }}
                    </ElButton>
                    <ElButton
                      size="small"
                      text
                      :loading="testingEndpointId === row.id"
                      @click="testEndpoint(row as RankingEndpoint)"
                    >
                      {{ t("rankingModels.detail.testEndpointAction") }}
                    </ElButton>
                  </div>
                </template>
              </ElTableColumn>
            </ElTable>
          </section>

          <section class="sl-card sl-stack" data-test="model-bound-pipelines">
            <div class="sl-inline sl-wrap" style="justify-content: space-between; gap: 8px">
              <h3>{{ t("rankingModels.detail.boundPipelinesTitle") }}</h3>
              <ElButton tag="router-link" size="small" to="/rules/pipelines">
                {{ t("rankingModels.detail.boundPipelinesGoLink") }}
              </ElButton>
            </div>
            <p v-if="boundPipelines.length === 0" class="sl-muted">
              {{ t("rankingModels.detail.boundPipelinesEmpty") }}
            </p>
            <ElTable v-else :data="boundPipelines" data-test="model-bound-pipelines-table">
              <ElTableColumn :label="t('rankingModels.detail.colPipelineName')" min-width="200">
                <template #default="{ row }">
                  <RouterLink
                    :to="`/rules/pipelines/${row.profile_id}`"
                    class="sl-link"
                    :data-test="`model-bound-pipeline-link-${row.profile_id}`"
                  >
                    {{ row.profile_name }}
                  </RouterLink>
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('rankingModels.detail.colPipelineSlug')" width="160">
                <template #default="{ row }">
                  <span class="mono-text">{{ row.profile_slug }}</span>
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('rankingModels.detail.colPipelineVersion')" width="180">
                <template #default="{ row }">
                  <span class="mono-text">{{ row.pipeline_version }}</span>
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('rankingModels.detail.colPipelineStatus')" width="150">
                <template #default="{ row }">
                  <StatusBadge
                    :label="row.status"
                    :tone="pipelineStatusTone(row.status)"
                  />
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('rankingModels.detail.colPipelineEndpoints')" min-width="160">
                <template #default="{ row }">
                  <span class="mono-text">{{ (row.endpoint_slugs ?? []).join(", ") || "—" }}</span>
                </template>
              </ElTableColumn>
            </ElTable>
          </section>
        </div>
      </ElTabPane>
    </ElTabs>

    <RankingTrainWizardDialog
      v-if="model"
      v-model="trainDialogOpen"
      :project-id="model.project_id"
      :initial-model-id="model.id"
      :initial-model-name="model.name"
      :trainer-configured="trainerConfigured"
      @started="() => loadDetail()"
    />
    <RankingDeployWizardDialog
      v-model="deployDialogOpen"
      :endpoint="deployTargetEndpoint ?? boundEndpoints[0] ?? null"
      @tested="loadDetail"
    />
    <RankingEndpointOrOnnxDialog
      v-model="bindDialogOpen"
      :project-id="model?.project_id ?? ''"
      :initial-model-id="model?.id"
      initial-tab="endpoint"
      @saved="loadDetail"
    />
  </div>
</template>

<style scoped>
.metrics-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 12px;
}
.importance-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 10px;
}
.importance-row {
  display: grid;
  grid-template-columns: 160px 1fr 56px;
  gap: 12px;
  align-items: center;
  font-size: 13px;
}
.importance-bar-wrap {
  height: 10px;
  border-radius: 999px;
  background: var(--surface-muted);
  overflow: hidden;
}
.importance-bar {
  height: 100%;
  border-radius: 999px;
  background: var(--accent);
}
.importance-val {
  text-align: right;
  font-family: var(--font-mono);
}
.mono-text {
  font-family: var(--font-mono);
  font-size: 12px;
}
.job-error {
  margin-top: 4px;
  color: var(--danger);
  font-size: 12px;
}
.trainer-alert__text {
  margin: 0 0 8px;
}
.trainer-alert__command {
  gap: 8px;
}
.command-code {
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--line);
  background: var(--surface-muted);
  font-family: var(--font-mono);
  font-size: 12px;
}
</style>
