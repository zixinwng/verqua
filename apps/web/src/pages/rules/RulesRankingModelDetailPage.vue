<script setup lang="ts">
import { ElButton, ElProgress, ElTable, ElTableColumn } from "element-plus";
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import {
  rankingApi,
  type RankingEndpoint,
  type RankingModel,
  type RankingModelVersion,
  type RankingTrainingJob,
} from "../../api/ranking";
import RankingDeployWizardDialog from "../../components/ranking/RankingDeployWizardDialog.vue";
import RankingTrainWizardDialog from "../../components/ranking/RankingTrainWizardDialog.vue";
import MetricTile from "../../ui-kit/MetricTile.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { BreadcrumbItem } from "../../ui-kit/types";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();

const modelId = computed(() => String(route.params.id ?? ""));
const loading = ref(false);
const model = ref<RankingModel | null>(null);
const versions = ref<RankingModelVersion[]>([]);
const jobs = ref<RankingTrainingJob[]>([]);
const boundEndpoints = ref<RankingEndpoint[]>([]);

const trainDialogOpen = ref(false);
const deployDialogOpen = ref(false);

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

async function loadDetail() {
  if (!modelId.value) return;
  loading.value = true;
  try {
    const res = await rankingApi.getModelDetail(modelId.value);
    model.value = res.item;
    versions.value = res.versions;
    jobs.value = res.training_jobs;
    boundEndpoints.value = res.bound_endpoints;
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void loadDetail();
});

function launchExperiment() {
  router.push({
    path: "/experiments/list",
    query: {
      create: "1",
      model_id: modelId.value,
      model_slug: model.value?.slug ?? "",
    },
  });
}

async function cancelJob(jobId: string) {
  await rankingApi.cancelTrainingJob(jobId);
  await loadDetail();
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
            @click="deployDialogOpen = true"
          >
            {{ t("rankingModels.actions.deployWizard") }}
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
        :label="t('rankingModels.detail.gmvLift')"
        :value="
          metrics.expected_gmv_lift !== undefined
            ? `${Number(metrics.expected_gmv_lift) >= 0 ? '+' : ''}${Number(metrics.expected_gmv_lift).toFixed(2)}%`
            : '—'
        "
      />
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

    <section class="sl-card">
      <h3>{{ t("rankingModels.detail.versionsTitle") }}</h3>
      <ElTable :data="versions" v-loading="loading">
        <ElTableColumn :label="t('rankingModels.detail.versionCol')" prop="version" width="120" />
        <ElTableColumn :label="t('rankingModels.detail.formatCol')" prop="artifact_format" width="140" />
        <ElTableColumn :label="t('rankingModels.detail.shaCol')" min-width="200">
          <template #default="{ row }">
            <span class="mono-text">{{ row.artifact_sha256 ? row.artifact_sha256.slice(0, 16) : "—" }}</span>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('rankingModels.detail.ndcg10')" width="130">
          <template #default="{ row }">
            {{ row.metrics?.ndcg_10 !== undefined ? Number(row.metrics.ndcg_10).toFixed(4) : "—" }}
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('rankingModels.detail.createdCol')" width="180">
          <template #default="{ row }">
            {{ formatTime(row.created_at) }}
          </template>
        </ElTableColumn>
      </ElTable>
    </section>

    <section class="sl-card">
      <h3>{{ t("rankingModels.detail.jobsTitle") }}</h3>
      <ElTable :data="jobs">
        <ElTableColumn prop="id" label="ID" width="170" />
        <ElTableColumn :label="t('rankingModels.detail.jobStatus')" width="130">
          <template #default="{ row }">
            <StatusBadge
              :label="row.status"
              :tone="row.status === 'succeeded' ? 'success' : row.status === 'failed' ? 'danger' : 'info'"
            />
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('rankingModels.detail.jobProgress')" width="180">
          <template #default="{ row }">
            <ElProgress :percentage="row.progress_pct" :stroke-width="8" />
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('rankingModels.detail.jobLogs')" min-width="240">
          <template #default="{ row }">
            <span class="mono-text">{{ row.logs_tail || row.error_message || "—" }}</span>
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

    <RankingTrainWizardDialog
      v-if="model"
      v-model="trainDialogOpen"
      :project-id="model.project_id"
      :initial-model-id="model.id"
      :initial-model-name="model.name"
      @started="loadDetail"
    />
    <RankingDeployWizardDialog
      v-model="deployDialogOpen"
      :endpoint="boundEndpoints[0] ?? null"
      @tested="loadDetail"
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
</style>
