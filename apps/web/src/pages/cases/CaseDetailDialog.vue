<script setup lang="ts">
import { ElButton, ElDialog, ElTable, ElTableColumn, ElTag } from "element-plus";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRouter } from "vue-router";
import type { CaseItem } from "../../api/client";
import type {
  UxCaseItem,
  UxCaseProvenance,
  UxExpandedBadcasesResult,
} from "../../api/ux/cases";
import SimilarBadcaseDiscovery from "../../components/cases/SimilarBadcaseDiscovery.vue";
import { useTimeWindow } from "../../composables/useTimeWindow";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import TimeRangeFilter from "../../ui-kit/TimeRangeFilter.vue";
import type { StatusTone } from "../../ui-kit/types";
import {
  armLabel,
  caseSourceLabel,
  formatPercent,
  formatScore,
  resolvedWindowLabel,
} from "../../utils/casesUx";
import { formatTime, prettyJson } from "../../utils/format";
import { normalizeTimeWindowDays } from "../../utils/timeWindow";

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    item: CaseItem | UxCaseItem | null;
    loading?: boolean;
    error?: string;
    clusterTitleMap?: Record<string, string>;
    hasPrev?: boolean;
    hasNext?: boolean;
    days?: number;
    projectId?: string;
  }>(),
  {
    loading: false,
    error: "",
    clusterTitleMap: () => ({}),
    hasPrev: undefined,
    hasNext: undefined,
    days: 7,
    projectId: undefined,
  },
);

const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
  (e: "update:days", value: number): void;
  (e: "prev"): void;
  (e: "next"): void;
  (e: "created", result: UxExpandedBadcasesResult): void;
}>();

const { t } = useI18n();
const router = useRouter();
const WINDOW_PRESETS = [7, 14, 30, 90] as const;
const { presetLabel, windowLabel } = useTimeWindow({
  initial: 7,
  presets: WINDOW_PRESETS,
});

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value),
});

const effectiveDays = computed(() =>
  normalizeTimeWindowDays(props.days ?? 7, WINDOW_PRESETS),
);

function onDaysChange(value: number) {
  emit("update:days", value);
}

const item = computed<UxCaseItem | null>(() => props.item as UxCaseItem | null);

const activeWindowLabel = computed(() =>
  resolvedWindowLabel(t, item.value?.metrics_window ?? null, effectiveDays.value),
);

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

const pvSource = computed<"live" | "stored">(() =>
  item.value?.pv_source === "live" ? "live" : "stored",
);

const displayPv = computed(() => {
  if (typeof item.value?.pv === "number" && Number.isFinite(item.value.pv)) {
    return item.value.pv;
  }
  return Number(item.value?.affected_pv ?? 0);
});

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
  const metricsRecord = item.value?.metrics
    ? (item.value.metrics as unknown)
    : metadata.metrics;
  if (!metricsRecord || typeof metricsRecord !== "object" || Array.isArray(metricsRecord)) {
    return null;
  }
  const record = asRecord(metricsRecord);
  const known = record.known === true;
  const percent = (value: unknown): string => formatPercent(value, 2);
  const numberValue = (value: unknown): string =>
    typeof value === "number" && Number.isFinite(value) ? String(value) : "—";
  const windowRecord = asRecord(record.window);
  const hasWindowTs =
    typeof windowRecord.from === "string" && typeof windowRecord.to === "string";
  const windowText = item.value?.metrics_window
    ? activeWindowLabel.value
    : hasWindowTs
      ? `${formatTime(windowRecord.from)} ~ ${formatTime(windowRecord.to)}`
      : activeWindowLabel.value;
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
    window: windowText,
    reason: typeof record.reason === "string" ? record.reason : "",
  };
});

const offlineMetrics = computed(() => item.value?.offline_metrics ?? null);
const personaSnapshot = computed<Record<string, unknown> | null>(() => {
  const snap = asRecord(asRecord(props.item).user_context_snapshot);
  return Object.keys(snap).length > 0 ? snap : null;
});
const personaBrands = computed<string[]>(() => {
  const profile = asRecord(personaSnapshot.value?.profile);
  const list = Array.isArray(profile.preferred_brands) ? profile.preferred_brands : [];
  return list.map((b) => asRecord(b).key).filter((k): k is string => typeof k === "string");
});
const personaCategories = computed<string[]>(() => {
  const profile = asRecord(personaSnapshot.value?.profile);
  const list = Array.isArray(profile.preferred_categories) ? profile.preferred_categories : [];
  return list.map((c) => asRecord(c).key).filter((k): k is string => typeof k === "string");
});
const personaTraceHighlights = computed<Array<Record<string, unknown>>>(() => {
  const trace = Array.isArray(asRecord(props.item).personalization_trace)
    ? (asRecord(props.item).personalization_trace as unknown[])
    : [];
  return trace
    .map((entry) => asRecord(entry))
    .sort((a, b) => Math.abs(Number(b.rank_delta ?? 0)) - Math.abs(Number(a.rank_delta ?? 0)))
    .slice(0, 3);
});
function replayWithPersona() {
  if (!personaSnapshot.value) return;
  void router.push({
    path: "/rules/sandbox",
    query: { persona_context: JSON.stringify({ user_context: personaSnapshot.value }) },
  });
  emit("update:modelValue", false);
}
const offlineRoundLabel = computed(() => {
  const offline = offlineMetrics.value;
  if (!offline?.round_id) return "";
  return t("ux.cases.caseDetail.offlineRound", {
    name: offline.round_name ?? offline.round_id,
  });
});

interface ProvenanceView {
  sourceType: string;
  sourceLabel: string;
  experiment: {
    experiment_id: string;
    name: string | null;
    status: string | null;
    arm: string | null | undefined;
    href: string;
  } | null;
  round: { round_id: string; name: string | null; status: string | null; href: string } | null;
  pipeline: {
    name: string | null;
    slug: string | null;
    version: string | null;
    href: string;
  } | null;
  ruleset: { version: string; name: string | null; href: string } | null;
  links: Array<{ kind: string; target_id: string; label: string | null; to: string }>;
  attribution: {
    source: string;
    model: string | null;
    provider: string | null;
    attributed_at: string | null;
  } | null;
}

const provenanceView = computed<ProvenanceView | null>(() => {
  const current = item.value;
  if (!current) return null;
  const metadata = asRecord(current.metadata);
  const context = asRecord(metadata.diagnosis_context);
  const provenance: UxCaseProvenance | undefined = current.provenance;
  if (provenance) {
    const links = Array.isArray(provenance.disposition_links)
      ? provenance.disposition_links
      : [];
    return {
      sourceType: provenance.source_type ?? current.source,
      sourceLabel: caseSourceLabel(t, provenance.source_type ?? current.source),
      experiment: provenance.experiment
        ? {
            experiment_id: provenance.experiment.experiment_id,
            name: provenance.experiment.name,
            status: provenance.experiment.status,
            arm: provenance.experiment.arm ?? "unknown",
            href: provenance.experiment.href,
          }
        : null,
      round: provenance.round ?? null,
      pipeline: provenance.pipeline ?? null,
      ruleset: provenance.ruleset
        ? {
            version: provenance.ruleset.version,
            name: provenance.ruleset.name,
            href: provenance.ruleset.href,
          }
        : null,
      links,
      attribution: provenance.attribution ?? null,
    };
  }
  const experimentId = current.experiment_id ?? current.linked_experiment_id;
  const roundId =
    current.source_round_id ??
    (typeof metadata.round_id === "string" ? metadata.round_id : null) ??
    (typeof metadata.eval_round_id === "string" ? metadata.eval_round_id : null);
  const rulesetVersion =
    current.linked_ruleset_version ??
    (typeof context.ruleset_version === "string" ? context.ruleset_version : null);
  const analysisSource =
    typeof metadata.analysis_source === "string" ? metadata.analysis_source : null;
  const attribution = analysisSource
    ? {
        source: analysisSource,
        model:
          typeof metadata.analysis_model === "string"
            ? metadata.analysis_model
            : analysisSource === "heuristic"
              ? "heuristic-rules"
              : null,
        provider:
          typeof metadata.analysis_provider === "string"
            ? metadata.analysis_provider
            : analysisSource === "heuristic"
              ? "heuristic"
              : "llm",
        attributed_at:
          typeof metadata.analyzed_at === "string"
            ? metadata.analyzed_at
            : current.updated_at,
      }
    : null;
  const links: ProvenanceView["links"] = [];
  if (current.cluster_id) {
    links.push({
      kind: "cluster",
      target_id: current.cluster_id,
      label: clusterLabel(current.cluster_id),
      to: `/cases/clusters/${encodeURIComponent(current.cluster_id)}`,
    });
  }
  if (experimentId) {
    links.push({
      kind: "experiment",
      target_id: experimentId,
      label: experimentId,
      to: `/experiments/${encodeURIComponent(experimentId)}`,
    });
  }
  if (roundId) {
    links.push({
      kind: "eval_round",
      target_id: roundId,
      label: roundId,
      to: `/eval/rounds/${encodeURIComponent(roundId)}`,
    });
  }
  if (rulesetVersion) {
    links.push({
      kind: "ruleset",
      target_id: rulesetVersion,
      label: rulesetVersion,
      to: `/rules/releases?ruleset_version=${encodeURIComponent(rulesetVersion)}`,
    });
  }
  return {
    sourceType: current.source,
    sourceLabel: caseSourceLabel(t, current.source),
    experiment: experimentId
      ? {
          experiment_id: experimentId,
          name: null,
          status: null,
          arm: "unknown",
          href: `/experiments/${encodeURIComponent(experimentId)}`,
        }
      : null,
    round: roundId
      ? {
          round_id: roundId,
          name: null,
          status: null,
          href: `/eval/rounds/${encodeURIComponent(roundId)}`,
        }
      : null,
    pipeline: null,
    ruleset: rulesetVersion
      ? {
          version: rulesetVersion,
          name: null,
          href: `/rules/releases?ruleset_version=${encodeURIComponent(rulesetVersion)}`,
        }
      : null,
    links,
    attribution,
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

function onDiscoveryCreated(result: UxExpandedBadcasesResult) {
  emit("created", result);
}
</script>

<template>
  <ElDialog
    v-model="visible"
    :title="item ? `${t('cases.items.detailTitle')} · ${item.query}` : t('cases.items.detailTitle')"
    width="900px"
    data-test="case-detail-dialog"
  >
    <div class="sl-stack case-detail__body" data-test="case-detail-content">
      <div class="case-detail__window-row" data-test="case-detail-window-row">
        <span class="sl-field__label">{{ t("ux.cases.caseDetail.windowLabel") }}</span>
        <TimeRangeFilter
          :model-value="effectiveDays"
          :presets="[...WINDOW_PRESETS]"
          :format-preset="presetLabel"
          :format-window="windowLabel"
          :aria-label="t('ux.cases.caseDetail.windowAria')"
          size="sm"
          test-id="case-detail-window"
          @update:model-value="onDaysChange"
        />
      </div>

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
              {{ item.pv ?? item.affected_pv }}
              <span
                v-if="pvSource === 'stored'"
                class="sl-window-badge sl-window-badge--snapshot"
                data-test="case-detail-pv-source"
              >
                {{ t("ux.cases.items.pvSourceStored") }}
              </span>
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
          v-if="personaSnapshot"
          class="case-detail__section"
          data-test="badcase-persona-snapshot"
        >
          <div class="sl-section-head">
            <strong>{{ t("personalization.eval.personasSelectLabel") }}</strong>
            <ElButton size="small" type="primary" plain data-test="replay-with-persona-btn" @click="replayWithPersona">
              {{ t("personalization.replayPersonaBtn") }}
            </ElButton>
          </div>
          <div class="sl-inline sl-wrap">
            <ElTag v-if="personaSnapshot.cohort" size="small" type="info">{{ String(personaSnapshot.cohort) }}</ElTag>
            <ElTag v-for="b in personaBrands" :key="'pb-' + b" size="small" effect="plain">{{ b }}</ElTag>
            <ElTag v-for="c in personaCategories" :key="'pc-' + c" size="small" effect="plain">{{ c }}</ElTag>
            <ElTag v-if="personaSnapshot.user_id_hash" size="small" effect="plain">
              hash: {{ String(personaSnapshot.user_id_hash).slice(0, 12) }}…
            </ElTag>
          </div>
          <ul v-if="personaTraceHighlights.length > 0" data-test="badcase-pers-trace-list">
            <li v-for="(entry, idx) in personaTraceHighlights" :key="idx">
              {{ entry.item_id }}: rank_delta={{ entry.rank_delta }} · {{ (Array.isArray(entry.personalization_reasons) ? entry.personalization_reasons.join(", ") : "") }}
            </li>
          </ul>
        </section>

        <section
          v-if="diagnosisMetrics"
          class="case-detail__section"
          data-test="case-detail-metrics"
        >
          <div class="sl-inline sl-wrap" style="align-items: center; gap: 8px">
            <h3 class="sl-card__title">
              {{ t("ux.cases.caseDetail.onlineTitle") }}
            </h3>
          </div>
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

        <section class="case-detail__section" data-test="case-detail-offline">
          <div class="sl-inline sl-wrap" style="align-items: center; gap: 8px">
            <h3 class="sl-card__title">{{ t("ux.cases.caseDetail.offlineTitle") }}</h3>
            <StatusBadge
              :label="offlineMetrics?.known ? t('ux.cases.common.known') : t('ux.cases.common.unknown')"
              :tone="offlineMetrics?.known ? 'success' : 'neutral'"
            />
          </div>
          <template v-if="offlineMetrics?.known">
            <div class="case-detail__metrics-grid">
              <div class="case-detail__metric">
                <span class="sl-field__label">{{ t("ux.cases.caseDetail.metricNdcg") }}</span>
                <strong data-test="case-offline-ndcg">{{ formatScore(offlineMetrics.ndcg) }}</strong>
              </div>
              <div class="case-detail__metric">
                <span class="sl-field__label">{{ t("ux.cases.caseDetail.metricTopk") }}</span>
                <strong data-test="case-offline-topk">{{ formatScore(offlineMetrics.topk_avg_score) }}</strong>
              </div>
              <div class="case-detail__metric">
                <span class="sl-field__label">{{ t("ux.cases.caseDetail.metricLowScore") }}</span>
                <strong data-test="case-offline-low">
                  {{ offlineMetrics.low_score_count ?? "—" }}
                </strong>
              </div>
              <div class="case-detail__metric">
                <span class="sl-field__label">{{ t("ux.cases.caseDetail.metricAvgRelevance") }}</span>
                <strong>{{ formatScore(offlineMetrics.avg_relevance_score) }}</strong>
              </div>
              <div class="case-detail__metric">
                <span class="sl-field__label">{{ t("ux.cases.caseDetail.metricLowScoreRate") }}</span>
                <strong>{{ formatPercent(offlineMetrics.low_score_rate) }}</strong>
              </div>
            </div>
            <div class="sl-inline sl-wrap" style="gap: 8px">
              <RouterLink
                v-if="offlineMetrics.round_id"
                class="sl-link"
                :to="`/eval/rounds/${offlineMetrics.round_id}`"
                data-test="case-offline-round-link"
              >
                {{ offlineRoundLabel }}
              </RouterLink>
              <span v-if="offlineMetrics.gate_run_id" class="sl-field__hint">
                {{ t("ux.cases.caseDetail.offlineGate", { id: offlineMetrics.gate_run_id }) }}
              </span>
            </div>
          </template>
          <p v-else class="sl-card__description" data-test="case-offline-unknown">
            {{ t("ux.cases.caseDetail.offlineUnknown") }}
          </p>
        </section>

        <section
          v-if="provenanceView"
          class="case-detail__section"
          data-test="case-detail-provenance"
        >
          <h3 class="sl-card__title">{{ t("ux.cases.caseDetail.provenanceTitle") }}</h3>
          <div class="case-detail__prov-grid">
            <div class="case-detail__prov-block" data-test="case-provenance-source">
              <span class="sl-field__label">{{ t("ux.cases.caseDetail.provenanceSource") }}</span>
              <span class="sl-field__hint">
                {{ t("ux.cases.caseDetail.sourceType", { type: provenanceView.sourceLabel }) }}
              </span>
              <RouterLink
                v-if="provenanceView.experiment"
                class="sl-link"
                :to="provenanceView.experiment.href"
                data-test="case-provenance-experiment"
              >
                {{
                  t("ux.cases.caseDetail.experimentLine", {
                    name: provenanceView.experiment.name ?? provenanceView.experiment.experiment_id,
                    arm: armLabel(t, provenanceView.experiment.arm),
                    status: provenanceView.experiment.status ?? "—",
                  })
                }}
              </RouterLink>
              <span v-else class="sl-field__hint">{{ t("ux.cases.caseDetail.noExperiment") }}</span>
              <RouterLink
                v-if="provenanceView.round"
                class="sl-link"
                :to="provenanceView.round.href"
                data-test="case-provenance-round"
              >
                {{
                  t("ux.cases.caseDetail.roundLine", {
                    name: provenanceView.round.name ?? provenanceView.round.round_id,
                    status: provenanceView.round.status ?? "—",
                  })
                }}
              </RouterLink>
              <span v-else class="sl-field__hint">{{ t("ux.cases.caseDetail.noRound") }}</span>
            </div>
            <div class="case-detail__prov-block" data-test="case-provenance-pipeline">
              <span class="sl-field__label">{{ t("ux.cases.caseDetail.provenancePipeline") }}</span>
              <RouterLink
                v-if="provenanceView.pipeline"
                class="sl-link"
                :to="provenanceView.pipeline.href"
              >
                {{
                  t("ux.cases.detail.pipelineValue", {
                    name: provenanceView.pipeline.name ?? provenanceView.pipeline.slug ?? "default",
                    slug: provenanceView.pipeline.slug ?? "default",
                    version: provenanceView.pipeline.version ?? "—",
                  })
                }}
              </RouterLink>
              <span v-else class="sl-field__hint">—</span>
            </div>
            <div class="case-detail__prov-block" data-test="case-provenance-ruleset">
              <span class="sl-field__label">{{ t("ux.cases.caseDetail.provenanceRuleset") }}</span>
              <RouterLink
                v-if="provenanceView.ruleset"
                class="sl-link"
                :to="provenanceView.ruleset.href"
              >
                {{
                  provenanceView.ruleset.name
                    ? t("ux.cases.detail.rulesetValue", {
                        name: provenanceView.ruleset.name,
                        version: provenanceView.ruleset.version,
                      })
                    : t("ux.cases.detail.rulesetFallback", {
                        version: provenanceView.ruleset.version,
                      })
                }}
              </RouterLink>
              <span v-else class="sl-field__hint">{{ t("ux.cases.detail.rulesetNone") }}</span>
            </div>
            <div class="case-detail__prov-block" data-test="case-provenance-disposition">
              <span class="sl-field__label">{{ t("ux.cases.caseDetail.provenanceDisposition") }}</span>
              <div v-if="provenanceView.links.length > 0" class="sl-inline sl-wrap" style="gap: 6px">
                <RouterLink
                  v-for="(link, index) in provenanceView.links"
                  :key="`${link.kind}-${link.target_id}-${index}`"
                  class="sl-link"
                  :to="link.to"
                >
                  {{ link.label ?? link.target_id }}
                </RouterLink>
              </div>
              <span v-else class="sl-field__hint">{{ t("ux.cases.detail.noLinks") }}</span>
            </div>
          </div>
          <span
            v-if="provenanceView.attribution && provenanceView.attribution.source !== 'none'"
            class="sl-field__hint"
            data-test="case-provenance-attribution"
          >
            {{
              t("ux.cases.caseDetail.attrLine", {
                model: provenanceView.attribution.model ?? "—",
                provider: provenanceView.attribution.provider ?? "—",
                time: formatTime(provenanceView.attribution.attributed_at),
              })
            }}
          </span>
        </section>

        <SimilarBadcaseDiscovery
          :cluster-id="item.cluster_id"
          :case-id="item.id"
          :project-id="props.projectId"
          :days="effectiveDays"
          test-id="case-detail-discover-similar"
          @created="onDiscoveryCreated"
        />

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
  max-height: 72vh;
  overflow: auto;
  padding-right: 4px;
}

.case-detail__window-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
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

.case-detail__prov-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 16px;
}

.case-detail__prov-block {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--surface-muted);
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
  .case-detail__meta-grid,
  .case-detail__prov-grid {
    grid-template-columns: 1fr;
  }
  .case-detail__metrics-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
</style>
