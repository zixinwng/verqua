<script setup lang="ts">
import { ElButton, ElTable, ElTableColumn } from "element-plus";
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import type { CasesOverviewSeverity } from "../../api/client";
import {
  uxCasesApi,
  type UxCasesOverviewResult,
  type UxOverviewTopCluster,
} from "../../api/ux/cases";
import { useAsyncData } from "../../composables/useAsyncData";
import { useProjectStore } from "../../stores/project";
import ErrorState from "../../ui-kit/ErrorState.vue";
import MetricTile from "../../ui-kit/MetricTile.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import TimeRangeFilter from "../../ui-kit/TimeRangeFilter.vue";
import type { StatusTone } from "../../ui-kit/types";
import { useTimeWindow } from "../../composables/useTimeWindow";
import { inclusiveUtcWindowDates } from "../../utils/timeWindow";
import {
  clusterStatusLabel,
  clusterStatusTone,
  formatPv as formatPvNumber,
  formatPercent as formatPercentValue,
  rootCauseLabel,
  severityLabel,
  severityTone,
  signalLabel,
  stageLabel,
  stageTone,
  trackLabel,
} from "../../utils/casesUx";
import CasesTelemetryScanDialog from "./CasesTelemetryScanDialog.vue";

const { t } = useI18n();
const projectStore = useProjectStore();
const {
  days,
  presets: windowPresets,
  setDays,
  presetLabel,
  windowLabel,
} = useTimeWindow({
  initial: 7,
  presets: [7, 14, 30, 90],
});
const scanVisible = ref(false);

const state = useAsyncData(
  () =>
    uxCasesApi.getCasesOverview({
      ...(projectStore.activeProjectId
        ? { project_id: projectStore.activeProjectId }
        : {}),
      days: days.value,
    }),
  null as UxCasesOverviewResult | null,
);

watch(
  () => projectStore.activeProjectId,
  () => {
    void state.run();
  },
);

watch(days, () => {
  void state.run();
});

onMounted(async () => {
  if (!projectStore.loaded) await projectStore.load();
  void state.run();
});

async function onScanCompleted() {
  await state.run();
}

const overview = computed<UxCasesOverviewResult | null>(() => {
  const value = state.data.value;
  return value && value.kpis ? value : null;
});
const hasData = computed(() => Boolean(overview.value && overview.value.kpis.total_clusters > 0));
const overviewWindowLabel = computed(() => {
  const window = overview.value?.window;
  const dates = inclusiveUtcWindowDates(window ?? {});
  if (window && window.days === days.value && dates) {
    return windowLabel(dates.from, dates.to, window.days);
  }
  return windowLabel();
});
const bubbles = computed(() => (overview.value?.top_clusters ?? []).slice(0, 10));
const maxPv = computed(() =>
  Math.max(1, ...bubbles.value.map((cluster) => cluster.pv)),
);

function formatPercent(value: unknown): string {
  return formatPercentValue(value);
}

function formatPv(value: unknown): string {
  return formatPvNumber(value);
}

function normalizeSeverity(value: unknown): CasesOverviewSeverity {
  if (value === "critical" || value === "high" || value === "medium" || value === "low") {
    return value;
  }
  return "medium";
}

function severityText(value: unknown): string {
  return severityLabel(t, value);
}

function severityClass(value: unknown): string {
  return `severity-${normalizeSeverity(value)}`;
}

function severityBadgeTone(value: unknown): StatusTone {
  return severityTone(value);
}

function statusTone(status: unknown): StatusTone {
  return clusterStatusTone(status);
}

function statusLabel(status: unknown): string {
  return clusterStatusLabel(t, status);
}

function signalText(bucket: unknown): string {
  return signalLabel(t, bucket);
}

function rootCauseText(category: unknown): string {
  return rootCauseLabel(t, category);
}

function pvSourceLabel(source: unknown): string {
  return source === "live"
    ? t("cases.overview.pvSourceLive")
    : t("cases.overview.pvSourceStored");
}

function topClusterStage(cluster: UxOverviewTopCluster): string {
  if (cluster.stage?.key) return stageLabel(t, cluster.stage);
  return "";
}

function bubbleStyle(cluster: UxOverviewTopCluster): Record<string, string> {
  const ratio = Math.min(1, Math.max(0, cluster.pv / maxPv.value));
  const size = Math.round(96 + 56 * Math.sqrt(ratio));
  return {
    width: `${size}px`,
    height: `${size}px`,
    fontSize: size < 112 ? "11px" : size < 130 ? "12px" : "13px",
  };
}

function barWidth(share: unknown): string {
  const value = typeof share === "number" && Number.isFinite(share) ? share : 0;
  return `${Math.max(0, Math.min(100, value * 100))}%`;
}

function quoteSummary(value: unknown): string {
  const cluster = value as UxOverviewTopCluster;
  const queries = (cluster.representative_queries ?? [])
    .map((item) => item.query)
    .slice(0, 3)
    .join(" · ");
  return queries || "—";
}

function stageLink(status: string) {
  return { path: "/cases/clusters", query: { status } };
}
</script>

<template>
  <div class="sl-stack" data-test="cases-overview-page">
    <PageHeader
      :title="t('cases.overview.title')"
      :subtitle="t('cases.overview.subtitle')"
    >
      <template #actions>
        <div class="sl-inline" style="align-items: center; gap: 8px; flex-wrap: nowrap">
          <TimeRangeFilter
            :model-value="days"
            :presets="windowPresets"
            :format-preset="presetLabel"
            :format-window="windowLabel"
            :aria-label="t('common.timeRange.ariaLabel')"
            test-id="overview-window"
            @update:model-value="setDays"
          />
          <ElButton data-test="cases-scan-open" @click="scanVisible = true">
            {{ t("cases.governance.scan.action") }}
          </ElButton>
          <ElButton
            :loading="state.loading.value"
            data-test="overview-refresh"
            @click="state.run"
          >
            {{ t("cases.overview.refresh") }}
          </ElButton>
        </div>
      </template>
    </PageHeader>

    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('cases.overview.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />

    <template v-else-if="overview">
      <section
        v-if="!hasData"
        class="sl-card sl-stack overview-empty"
        data-test="overview-empty"
      >
        <h2 class="sl-card__title">{{ t("cases.overview.emptyTitle") }}</h2>
        <p class="sl-card__description">{{ t("cases.overview.emptyHint") }}</p>
        <div class="sl-inline" style="flex-wrap: wrap">
          <RouterLink
            class="sl-button sl-button--primary sl-button--sm"
            to="/cases/items"
            data-test="overview-go-discover"
          >
            {{ t("cases.overview.goDiscover") }}
          </RouterLink>
          <RouterLink
            class="sl-button sl-button--secondary sl-button--sm"
            to="/cases/items?import=1"
            data-test="overview-go-import"
          >
            {{ t("cases.overview.goImport") }}
          </RouterLink>
        </div>
      </section>

      <template v-else>
        <section
          class="sl-grid overview-kpis"
          data-test="overview-kpis"
        >
          <MetricTile
            :label="t('cases.overview.kpiActiveClusters')"
            :value="overview.kpis.active_clusters"
            :hint="t('cases.overview.kpiActiveClustersHint', { total: overview.kpis.total_clusters })"
            :window-label="overviewWindowLabel"
            tone="warning"
            data-test="overview-kpi-clusters"
          />
          <MetricTile
            :label="t('cases.overview.kpiActiveBadcases')"
            :value="overview.kpis.active_badcases"
            :hint="t('cases.overview.kpiActiveBadcasesHint', { total: overview.kpis.total_badcases })"
            :window-label="overviewWindowLabel"
            tone="accent"
            data-test="overview-kpi-badcases"
          />
          <MetricTile
            :label="t('cases.overview.kpiClustered')"
            :value="overview.kpis.clustered_badcases"
            :hint="t('cases.overview.kpiClusteredHint', {
              avg: overview.kpis.average_cases_per_cluster.toFixed(1),
            })"
            :window-label="overviewWindowLabel"
            tone="info"
            data-test="overview-kpi-clustered"
          />
          <MetricTile
            :label="t('cases.overview.kpiActivePv')"
            :value="formatPv(overview.kpis.active_pv)"
            :hint="t('cases.overview.kpiActivePvHint', {
              live: overview.kpis.live_metrics_clusters,
              total: overview.kpis.active_clusters,
            })"
            :window-label="overviewWindowLabel"
            tone="danger"
            data-test="overview-kpi-pv"
          />
          <MetricTile
            :label="t('cases.overview.kpiResolution')"
            :value="formatPercent(overview.kpis.resolution_rate)"
            :hint="t('cases.overview.kpiResolutionHint', {
              resolved: overview.kpis.resolved_clusters,
              total: overview.kpis.total_clusters,
            })"
            :window-label="overviewWindowLabel"
            tone="success"
            data-test="overview-kpi-resolution"
          />
        </section>

        <div class="overview-grid">
          <section class="sl-card sl-stack" data-test="overview-bubble-map">
            <h2 class="sl-card__title">{{ t("cases.overview.issueMapTitle") }}</h2>
            <div v-if="bubbles.length > 0" class="overview-bubbles">
              <RouterLink
                v-for="cluster in bubbles"
                :key="cluster.cluster_id"
                :to="`/cases/clusters/${cluster.cluster_id}`"
                class="overview-bubble"
                :class="severityClass(cluster.severity)"
                :style="bubbleStyle(cluster)"
                :data-test="`overview-bubble-${cluster.cluster_id}`"
                :title="`${cluster.title} · ${formatPv(cluster.pv)} (${pvSourceLabel(cluster.pv_source)})`"
              >
                <strong class="overview-bubble__title">{{ cluster.title }}</strong>
                <span class="overview-bubble__pv">{{ formatPv(cluster.pv) }}</span>
              </RouterLink>
            </div>
            <p v-else class="sl-card__description">
              {{ t("cases.overview.issueMapEmpty") }}
            </p>
            <div class="overview-legend" data-test="overview-legend">
              <span class="overview-legend__item">
                <span class="overview-legend__size" aria-hidden="true" />
                {{ t("cases.overview.issueMapLegendSize") }}
              </span>
              <span class="overview-legend__item">
                <span class="overview-legend__swatches" aria-hidden="true">
                  <i class="severity-low" />
                  <i class="severity-medium" />
                  <i class="severity-high" />
                  <i class="severity-critical" />
                </span>
                {{ t("cases.overview.issueMapLegendColor") }}
              </span>
            </div>
          </section>

          <section class="sl-card sl-stack" data-test="overview-type-distribution">
            <div class="sl-inline" style="justify-content: space-between; flex-wrap: wrap">
              <h2 class="sl-card__title">{{ t("cases.overview.typeTitle") }}</h2>
              <span class="sl-field__hint">{{ t("cases.overview.typeHint") }}</span>
            </div>
            <div
              v-for="bucket in overview.type_distribution"
              :key="bucket.signal_bucket"
              class="overview-type-row"
              :data-test="`overview-type-${bucket.signal_bucket}`"
            >
              <div class="overview-type-row__head">
                <strong>{{ signalText(bucket.signal_bucket) }}</strong>
                <span class="sl-field__hint">
                  {{
                    t("cases.overview.typeMeta", {
                      pv: formatPv(bucket.pv),
                      pvShare: formatPercent(bucket.pv_share),
                      count: bucket.cluster_count,
                      countShare: formatPercent(bucket.cluster_share),
                    })
                  }}
                </span>
              </div>
              <div class="overview-bar-track">
                <div
                  class="overview-bar-fill"
                  :class="severityClass(bucket.severity)"
                  :style="{ width: barWidth(bucket.pv_share) }"
                />
              </div>
            </div>
            <p v-if="overview.type_distribution.length === 0" class="sl-card__description">
              {{ t("cases.overview.typeEmpty") }}
            </p>
          </section>
        </div>

        <section class="sl-card sl-stack" data-test="overview-progress">
          <div class="sl-inline" style="justify-content: space-between; flex-wrap: wrap">
            <h2 class="sl-card__title">{{ t("cases.overview.progressTitle") }}</h2>
            <span class="sl-field__hint">
              {{
                t("cases.overview.progressHint", {
                  resolved: overview.kpis.resolved_clusters,
                  total: overview.kpis.total_clusters,
                  rate: formatPercent(overview.kpis.resolution_rate),
                })
              }}
            </span>
          </div>
          <div class="overview-progress-stages">
            <RouterLink
              v-for="stage in overview.status_progress"
              :key="stage.status"
              :to="stageLink(stage.status)"
              class="overview-stage"
              :class="`stage-${stage.status}`"
              :data-test="`overview-stage-${stage.status}`"
            >
              <StatusBadge :label="statusLabel(stage.status)" :tone="statusTone(stage.status)" />
              <strong class="overview-stage__count">{{ stage.cluster_count }}</strong>
              <span class="sl-field__hint">
                {{ formatPercent(stage.share) }} · PV {{ formatPv(stage.pv) }}
              </span>
            </RouterLink>
          </div>
          <div class="overview-progress-bar" aria-hidden="true">
            <span
              v-for="stage in overview.status_progress"
              :key="stage.status"
              class="overview-progress-segment"
              :class="`stage-${stage.status}`"
              :style="{ width: barWidth(stage.share) }"
            />
          </div>
        </section>

        <section class="sl-card sl-stack" data-test="overview-top-clusters">
          <div class="sl-inline sl-wrap" style="justify-content: space-between; align-items: center">
            <div class="sl-stack" style="gap: 2px">
              <h2 class="sl-card__title">
                {{ t("ux.cases.overview.topTitle", { n: overview.top_clusters.length }) }}
              </h2>
              <span class="sl-field__hint">{{ t("ux.cases.overview.topHint") }}</span>
            </div>
            <RouterLink
              class="sl-link"
              :to="{ path: '/cases/clusters', query: { days: days } }"
              data-test="overview-all-clusters-link"
            >
              {{ t("ux.cases.overview.topLink") }}
            </RouterLink>
          </div>
          <div class="overview-top-scroll">
            <ElTable
              :data="overview.top_clusters"
              row-key="cluster_id"
              style="width: 100%"
              data-test="overview-top-table"
            >
              <ElTableColumn :label="t('ux.cases.overview.colCluster')" min-width="220">
                <template #default="{ row }">
                  <div class="sl-stack" style="gap: 3px">
                    <RouterLink
                      class="sl-link"
                      :to="`/cases/clusters/${row.cluster_id}`"
                      :data-test="`overview-cluster-link-${row.cluster_id}`"
                    >
                      {{ row.title }}
                    </RouterLink>
                    <span class="sl-field__hint">{{ quoteSummary(row) }}</span>
                  </div>
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('ux.cases.overview.colSignal')" width="104">
                <template #default="{ row }">{{ signalText(row.signal_bucket) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('ux.cases.overview.colRootCause')" width="104">
                <template #default="{ row }">{{ rootCauseText(row.root_cause_category) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('ux.cases.overview.colSeverity')" width="100">
                <template #default="{ row }">
                  <StatusBadge
                    :label="severityText(row.severity)"
                    :tone="severityBadgeTone(row.severity)"
                  />
                </template>
              </ElTableColumn>
              <ElTableColumn
                :label="t('ux.cases.overview.colPv', { window: overviewWindowLabel })"
                min-width="180"
              >
                <template #default="{ row }">
                  <div class="overview-pv-cell">
                    <div class="sl-inline" style="justify-content: space-between">
                      <strong>{{ formatPv(row.pv) }}</strong>
                      <span
                        class="overview-pv-source"
                        :class="row.pv_source"
                        :data-test="`overview-pv-source-${row.cluster_id}`"
                      >
                        {{ pvSourceLabel(row.pv_source) }}
                      </span>
                    </div>
                    <div class="overview-bar-track overview-bar-track--sm">
                      <div
                        class="overview-bar-fill"
                        :class="severityClass(row.severity)"
                        :style="{ width: barWidth(row.pv_share) }"
                      />
                    </div>
                    <span class="sl-field__hint">{{ formatPercent(row.pv_share) }}</span>
                  </div>
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('ux.cases.overview.colCases')" prop="case_count" width="104" />
              <ElTableColumn :label="t('ux.cases.overview.colStatus')" width="100">
                <template #default="{ row }">
                  <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('ux.cases.overview.colStage')" min-width="190">
                <template #default="{ row }">
                  <div
                    v-if="topClusterStage(row as UxOverviewTopCluster)"
                    class="sl-stack"
                    style="gap: 2px"
                    :data-test="`overview-stage-cell-${row.cluster_id}`"
                  >
                    <StatusBadge
                      :label="topClusterStage(row as UxOverviewTopCluster)"
                      :tone="row.stage?.key ? stageTone(row.stage) : 'neutral'"
                    />
                    <span v-if="row.stage?.track" class="sl-field__hint">
                      {{ trackLabel(t, row.stage.track) }}
                    </span>
                  </div>
                  <span v-else class="sl-field__hint">—</span>
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('ux.cases.overview.colActions')" width="116">
                <template #default="{ row }">
                  <RouterLink
                    class="sl-button sl-button--secondary sl-button--sm"
                    :to="`/cases/clusters/${row.cluster_id}`"
                    :data-test="`overview-govern-${row.cluster_id}`"
                  >
                    {{ t("cases.overview.goGovern") }}
                  </RouterLink>
                </template>
              </ElTableColumn>
            </ElTable>
          </div>
        </section>
      </template>
    </template>

    <CasesTelemetryScanDialog
      v-model="scanVisible"
      :project-id="projectStore.activeProjectId || undefined"
      @completed="onScanCompleted"
    />
  </div>
</template>

<style scoped>
.overview-kpis {
  grid-template-columns: repeat(5, minmax(0, 1fr));
}
.overview-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
  gap: 16px;
}
.overview-bubbles {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 14px;
  min-height: 240px;
  padding: 12px 4px;
}
.overview-bubble {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  padding: 8px;
  border-radius: 50%;
  border: 1px solid var(--line);
  background: var(--sev-bg);
  color: var(--text);
  text-decoration: none;
  text-align: center;
  overflow: hidden;
  box-shadow: var(--shadow-sm);
  transition: transform 0.15s ease, box-shadow 0.15s ease;
}
.overview-bubble:hover {
  transform: translateY(-2px);
  box-shadow: var(--shadow-card);
}
.overview-bubble.severity-high,
.overview-bubble.severity-critical {
  color: var(--on-danger);
}
.overview-bubble__title {
  max-width: 92%;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  text-wrap: balance;
  overflow-wrap: break-word;
  line-height: 1.25;
}
.overview-bubble__pv {
  font-family: var(--font-mono);
  font-weight: 700;
}
.overview-bubble__meta {
  font-size: 10px;
  opacity: 0.82;
}
.severity-low {
  --sev-bg: color-mix(in srgb, var(--info) 16%, var(--surface));
}
.severity-medium {
  --sev-bg: color-mix(in srgb, var(--warning) 38%, var(--surface));
}
.severity-high {
  --sev-bg: color-mix(in srgb, var(--danger) 62%, var(--surface));
}
.severity-critical {
  --sev-bg: color-mix(in srgb, var(--danger) 88%, var(--surface));
}
.overview-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  align-items: center;
  color: var(--text-muted);
  font-size: 12px;
}
.overview-legend__item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.overview-legend__size {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.overview-legend__swatches {
  display: inline-flex;
  gap: 3px;
}
.overview-legend__swatches i {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--sev-bg);
  border: 1px solid var(--line);
}
.overview-type-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.overview-type-row__head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}
.overview-bar-track {
  width: 100%;
  height: 12px;
  border-radius: var(--radius-full);
  background: var(--surface-raised);
  overflow: hidden;
}
.overview-bar-track--sm {
  height: 8px;
}
.overview-bar-fill {
  height: 100%;
  min-width: 2px;
  border-radius: inherit;
  background: var(--sev-bg);
  transition: width 0.25s ease;
}
.overview-progress-stages {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 10px;
}
.overview-stage {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text);
  text-decoration: none;
}
.overview-stage:hover {
  border-color: var(--accent);
}
.overview-stage__count {
  font-size: 22px;
  line-height: 1.1;
}
.overview-progress-bar {
  display: flex;
  gap: 2px;
  width: 100%;
  height: 8px;
  border-radius: var(--radius-full);
  background: var(--surface-raised);
  overflow: hidden;
}
.overview-progress-segment {
  height: 100%;
  border-radius: 2px;
  background: var(--stage-color, var(--accent));
}
.stage-open {
  --stage-color: var(--warning);
}
.stage-attributed {
  --stage-color: var(--viz-violet);
}
.stage-fixing {
  --stage-color: var(--viz-blue);
}
.stage-verified {
  --stage-color: var(--viz-green);
}
.stage-closed {
  --stage-color: var(--text-faint);
}
.overview-pv-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.overview-pv-source {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: var(--radius-full);
  border: 1px solid var(--line);
  color: var(--text-muted);
}
.overview-pv-source.live {
  color: var(--success-on-tint);
  border-color: var(--success);
  background: var(--success-soft);
}
.overview-pv-source.stored {
  color: var(--warning-on-tint);
  border-color: var(--warning);
  background: var(--warning-soft);
}
.overview-empty {
  align-items: flex-start;
}
.overview-top-scroll {
  width: 100%;
  overflow-x: auto;
}
.overview-top-scroll :deep(.el-table) {
  min-width: 1280px;
}
@media (max-width: 1100px) {
  .overview-kpis {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .overview-grid {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 720px) {
  .overview-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .overview-progress-stages {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
