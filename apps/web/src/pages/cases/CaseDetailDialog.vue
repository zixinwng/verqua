<script setup lang="ts">
import { ElButton, ElDialog, ElTable, ElTableColumn } from "element-plus";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import type { CaseItem } from "../../api/client";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { formatTime, prettyJson } from "../../utils/format";

const props = defineProps<{
  modelValue: boolean;
  item: CaseItem | null;
  loading?: boolean;
  error?: string;
  clusterTitleMap?: Record<string, string>;
  hasPrev?: boolean;
  hasNext?: boolean;
}>();

const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
  (e: "prev"): void;
  (e: "next"): void;
}>();

const { t } = useI18n();

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value),
});

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function statusLabel(status: unknown): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `cases.items.status.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function statusTone(status: unknown): StatusTone {
  if (status === "new" || status === "reopened") return "warning";
  if (status === "triaged") return "info";
  if (status === "attributed" || status === "fixing") return "accent";
  if (status === "verified") return "success";
  return "neutral";
}

function signalLabel(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const key = `cases.items.signals.${value}`;
  const translated = t(key);
  return translated === key ? value : translated;
}

function severityLabel(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const key = `cases.items.severities.${value}`;
  const translated = t(key);
  return translated === key ? value : translated;
}

function clusterLabel(clusterId: string | null | undefined): string {
  if (!clusterId) return "—";
  return props.clusterTitleMap?.[clusterId] ?? clusterId;
}

interface SnapshotDisplayRow {
  rank: string;
  title: string;
  itemId: string;
  score: string;
  tags: string;
}

const snapshotRows = computed<SnapshotDisplayRow[]>(() => {
  const items = props.item?.snapshot_items ?? [];
  return items.map((entry, index) => {
    const record = asRecord(entry);
    const rank =
      typeof record.rank === "number" || typeof record.rank === "string"
        ? String(record.rank)
        : String(index + 1);
    const itemId =
      typeof record.item_id === "string"
        ? record.item_id
        : typeof record.product_id === "string"
          ? record.product_id
          : "—";
    const title =
      typeof record.title === "string" && record.title.trim() ? record.title : itemId;
    const grade = typeof record.grade === "number" ? String(record.grade) : "";
    const score = typeof record.score === "number" ? record.score.toFixed(2) : "";
    return {
      rank,
      title,
      itemId,
      score: grade || score || "—",
      tags: asStringArray(record.symptom_tags).join(", ") || "—",
    };
  });
});

const diagnosisMetrics = computed(() => {
  const metadata = asRecord(props.item?.metadata);
  const metrics = metadata.metrics;
  if (!metrics || typeof metrics !== "object" || Array.isArray(metrics)) return null;
  const record = asRecord(metrics);
  const known = record.known === true;
  const percent = (value: unknown): string =>
    typeof value === "number" && Number.isFinite(value) ? `${(value * 100).toFixed(2)}%` : "—";
  const numberValue = (value: unknown): string =>
    typeof value === "number" && Number.isFinite(value) ? String(value) : "—";
  const windowRecord = asRecord(record.window);
  return {
    known,
    pv: numberValue(record.pv),
    clicks: numberValue(record.clicks),
    conversions: numberValue(record.conversions),
    ctr: percent(record.ctr),
    cvr: percent(record.cvr),
    zeroResultRate: percent(record.zero_result_rate),
    sources: asStringArray(record.sources).join(", ") || "—",
    updatedAt:
      typeof record.updated_at === "string" && record.updated_at
        ? formatTime(record.updated_at)
        : "—",
    window:
      typeof windowRecord.from === "string" && typeof windowRecord.to === "string"
        ? `${formatTime(windowRecord.from)} ~ ${formatTime(windowRecord.to)}`
        : "—",
    reason: typeof record.reason === "string" ? record.reason : "",
  };
});

const diagnosisContext = computed<Array<{ labelKey: string; value: string }>>(() => {
  const metadata = asRecord(props.item?.metadata);
  const context = asRecord(metadata.diagnosis_context);
  if (Object.keys(context).length === 0) return [];
  const rows: Array<{ labelKey: string; value: string }> = [];
  if (typeof context.effective_query === "string" && context.effective_query) {
    rows.push({
      labelKey: "cases.items.contextEffectiveQuery",
      value: context.effective_query,
    });
  }
  if (Array.isArray(context.expanded_queries) && context.expanded_queries.length > 0) {
    rows.push({
      labelKey: "cases.items.contextExpandedQueries",
      value: context.expanded_queries.filter((v): v is string => typeof v === "string").join(", "),
    });
  }
  const connector = asRecord(context.connector);
  if (typeof connector.name === "string" || typeof connector.type === "string") {
    rows.push({
      labelKey: "cases.items.contextConnector",
      value:
        [connector.name, connector.type]
          .filter((v): v is string => typeof v === "string" && v.length > 0)
          .join(" · ") || "—",
    });
  }
  if (typeof context.ruleset_version === "string" && context.ruleset_version) {
    rows.push({
      labelKey: "cases.items.contextRuleset",
      value: context.ruleset_version,
    });
  }
  if (Array.isArray(context.matched_rules) && context.matched_rules.length > 0) {
    rows.push({
      labelKey: "cases.items.contextMatchedRules",
      value: String(context.matched_rules.length),
    });
  }
  if (typeof context.result_count === "number") {
    rows.push({
      labelKey: "cases.items.contextResultCount",
      value: String(context.result_count),
    });
  }
  if (typeof metadata.analysis_source === "string") {
    rows.push({
      labelKey: "cases.items.contextAnalysisSource",
      value: metadata.analysis_source,
    });
  }
  return rows;
});
</script>

<template>
  <ElDialog
    v-model="visible"
    :title="item ? `${t('cases.items.detailTitle')} · ${item.query}` : t('cases.items.detailTitle')"
    width="820px"
    data-test="case-detail-dialog"
  >
    <div class="sl-stack case-detail__body" data-test="case-detail-content">
      <p v-if="error" class="sl-form-error" role="alert">{{ error }}</p>
      <template v-if="item">
        <div class="case-detail__summary">
          <div class="sl-inline sl-wrap">
            <StatusBadge :label="statusLabel(item.status)" :tone="statusTone(item.status)" />
            <StatusBadge :label="signalLabel(item.signal_type)" tone="info" />
            <StatusBadge :label="severityLabel(item.severity)" tone="warning" />
            <code class="case-detail__id">{{ item.id }}</code>
          </div>
          <div class="case-detail__meta-grid">
            <span>
              <strong>{{ t("cases.items.formPv") }}:</strong>
              {{ item.affected_pv }}
            </span>
            <span>
              <strong>{{ t("cases.items.colCluster") }}:</strong>
              <RouterLink
                v-if="item.cluster_id"
                class="sl-link"
                :to="`/cases/clusters/${item.cluster_id}`"
                @click="visible = false"
              >
                {{ clusterLabel(item.cluster_id) }}
              </RouterLink>
              <span v-else>—</span>
            </span>
            <span>
              <strong>{{ t("cases.items.detailTags") }}:</strong>
              {{ (item.symptom_tags ?? []).join(", ") || "—" }}
            </span>
            <span>
              <strong>{{ t("cases.items.detailReasons") }}:</strong>
              {{ (item.reasons ?? []).join("; ") || "—" }}
            </span>
          </div>
        </div>

        <section
          v-if="diagnosisMetrics"
          class="case-detail__section"
          data-test="case-detail-metrics"
        >
          <h3 class="sl-card__title">{{ t("cases.items.detailMetrics") }}</h3>
          <template v-if="!diagnosisMetrics.known">
            <p class="sl-card__description" data-test="case-metrics-unknown">
              {{ t("cases.items.metricsUnknown") }}
            </p>
            <span v-if="diagnosisMetrics.reason" class="sl-field__hint">
              {{ diagnosisMetrics.reason }}
            </span>
          </template>
          <template v-else>
            <div class="case-detail__metrics-grid">
              <div class="case-detail__metric">
                <span class="sl-field__label">{{ t("cases.items.metricPv") }}</span>
                <strong>{{ diagnosisMetrics.pv }}</strong>
              </div>
              <div class="case-detail__metric">
                <span class="sl-field__label">{{ t("cases.items.metricCtr") }}</span>
                <strong>{{ diagnosisMetrics.ctr }}</strong>
              </div>
              <div class="case-detail__metric">
                <span class="sl-field__label">{{ t("cases.items.metricCvr") }}</span>
                <strong>{{ diagnosisMetrics.cvr }}</strong>
              </div>
              <div class="case-detail__metric">
                <span class="sl-field__label">{{ t("cases.items.metricZeroRate") }}</span>
                <strong>{{ diagnosisMetrics.zeroResultRate }}</strong>
              </div>
              <div class="case-detail__metric">
                <span class="sl-field__label">{{ t("cases.items.metricClicks") }}</span>
                <strong>{{ diagnosisMetrics.clicks }}</strong>
              </div>
              <div class="case-detail__metric">
                <span class="sl-field__label">{{ t("cases.items.metricConversions") }}</span>
                <strong>{{ diagnosisMetrics.conversions }}</strong>
              </div>
            </div>
            <span class="sl-field__hint">
              {{
                t("cases.items.metricProvenance", {
                  sources: diagnosisMetrics.sources,
                  updatedAt: diagnosisMetrics.updatedAt,
                  window: diagnosisMetrics.window,
                })
              }}
            </span>
          </template>
        </section>

        <section class="case-detail__section" data-test="case-detail-evidence">
          <h3 class="sl-card__title">{{ t("cases.items.detailSnapshots") }}</h3>
          <p
            v-if="snapshotRows.length === 0"
            class="sl-card__description"
            data-test="case-snapshot-empty"
          >
            {{ t("cases.items.snapshotEmpty") }}
          </p>
          <ElTable
            v-else
            :data="snapshotRows"
            size="small"
            style="width: 100%"
            data-test="case-snapshot-table"
          >
            <ElTableColumn :label="t('cases.items.snapshotColRank')" prop="rank" width="72" />
            <ElTableColumn :label="t('cases.items.snapshotColTitle')" prop="title" min-width="220" />
            <ElTableColumn :label="t('cases.items.snapshotColItemId')" prop="itemId" min-width="140" />
            <ElTableColumn :label="t('cases.items.snapshotColScore')" prop="score" width="96" />
            <ElTableColumn :label="t('cases.items.snapshotColTags')" prop="tags" min-width="140" />
          </ElTable>
        </section>

        <section
          v-if="diagnosisContext.length > 0"
          class="case-detail__section"
          data-test="case-detail-context"
        >
          <h3 class="sl-card__title">{{ t("cases.items.detailContext") }}</h3>
          <div class="case-detail__meta-grid">
            <span v-for="row in diagnosisContext" :key="row.labelKey">
              <strong>{{ t(row.labelKey) }}:</strong> {{ row.value }}
            </span>
          </div>
        </section>

        <details class="case-detail__debug" data-test="case-detail-debug">
          <summary class="sl-field__label">{{ t("cases.items.detailDebug") }}</summary>
          <div class="sl-stack" style="margin-top: 8px">
            <span class="sl-field__label">{{ t("cases.items.detailSnapshots") }}</span>
            <pre class="sl-textarea" style="overflow: auto">{{ prettyJson(item.snapshot_items ?? []) }}</pre>
            <span class="sl-field__label">{{ t("cases.items.detailMetadata") }}</span>
            <pre class="sl-textarea" style="overflow: auto">{{ prettyJson(item.metadata ?? {}) }}</pre>
          </div>
        </details>
      </template>
      <p v-else-if="loading" class="sl-card__description">{{ t("common.loading") }}</p>
    </div>

    <template #footer>
      <div class="sl-inline case-detail__footer">
        <div v-if="hasPrev !== undefined || hasNext !== undefined" class="sl-inline">
          <ElButton :disabled="!hasPrev" data-test="case-detail-prev" @click="emit('prev')">
            {{ t("cases.items.prevCase") }}
          </ElButton>
          <ElButton :disabled="!hasNext" data-test="case-detail-next" @click="emit('next')">
            {{ t("cases.items.nextCase") }}
          </ElButton>
        </div>
        <ElButton @click="visible = false">{{ t("common.close") }}</ElButton>
      </div>
    </template>
  </ElDialog>
</template>

<style scoped>
.case-detail__body {
  max-height: 70vh;
  overflow: auto;
  padding-right: 4px;
}

.case-detail__summary,
.case-detail__section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--line);
}

.case-detail__id {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-muted);
}

.case-detail__meta-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 16px;
  font-size: 13px;
}

.case-detail__metrics-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 8px;
}

.case-detail__metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
}

.case-detail__debug {
  padding-top: 4px;
  cursor: pointer;
}

.case-detail__footer {
  width: 100%;
  justify-content: space-between;
}

.sl-wrap {
  flex-wrap: wrap;
  gap: 8px;
}

@media (max-width: 720px) {
  .case-detail__meta-grid {
    grid-template-columns: 1fr;
  }
  .case-detail__metrics-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
</style>
