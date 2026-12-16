<script setup lang="ts">
import { computed, onMounted } from "vue";
import { useI18n } from "vue-i18n";
import {
  casesApi,
  evalApi,
  experimentsApi,
  rulesApi,
  type AutopilotRun,
  type EnabledModule,
  type EvalGateRun,
} from "../api/client";
import { useTenantStore } from "../stores/tenant";
import AppSkeleton from "../ui-kit/AppSkeleton.vue";
import ErrorState from "../ui-kit/ErrorState.vue";
import MetricTile from "../ui-kit/MetricTile.vue";
import PageHeader from "../ui-kit/PageHeader.vue";
import StatusBadge from "../ui-kit/StatusBadge.vue";
import { useAsyncData } from "../composables/useAsyncData";
import { formatTime } from "../utils/format";

interface OverviewData {
  openCases: number;
  activeRulesets: number;
  runningExperiments: number;
  latestNdcg: string;
  latestGateStatus: string;
  latestGateTone: "success" | "danger" | "warning" | "neutral";
  pendingAttributions: number;
  pendingSuggestions: number;
  activeAlerts: number;
  recentRuns: AutopilotRun[];
}

const EMPTY_OVERVIEW: OverviewData = {
  openCases: 0,
  activeRulesets: 0,
  runningExperiments: 0,
  latestNdcg: "—",
  latestGateStatus: "",
  latestGateTone: "neutral",
  pendingAttributions: 0,
  pendingSuggestions: 0,
  activeAlerts: 0,
  recentRuns: [],
};

const { t } = useI18n();
const tenant = useTenantStore();

function latestGate(gates: EvalGateRun[]): EvalGateRun | null {
  if (gates.length === 0) return null;
  return [...gates].sort((left, right) => {
    const leftTime = left.created_at ?? "";
    const rightTime = right.created_at ?? "";
    return leftTime < rightTime ? 1 : leftTime > rightTime ? -1 : 0;
  })[0]!;
}

const loader = async (): Promise<OverviewData> => {
  const enabled = tenant.enabledModules;
  const canEval = enabled.includes("eval");
  const canCases = enabled.includes("cases");
  const canRules = enabled.includes("rules");
  const canExperiments = enabled.includes("experiments");

  const [
    gates,
    openCaseItems,
    rulesets,
    ruleSuggestions,
    autopilotRuns,
    experiments,
    alerts,
    clusters,
  ] = await Promise.all([
    canEval ? evalApi.listGates() : Promise.resolve([] as EvalGateRun[]),
    canCases ? casesApi.listCases({ status: "open", limit: 500 }) : Promise.resolve([]),
    canRules ? rulesApi.listRulesets() : Promise.resolve([]),
    canRules ? rulesApi.listAiSuggestions() : Promise.resolve([]),
    canRules ? rulesApi.listAutopilotRuns() : Promise.resolve([]),
    canExperiments ? experimentsApi.listExperiments() : Promise.resolve([]),
    canExperiments ? experimentsApi.listAlerts() : Promise.resolve([]),
    canCases ? casesApi.listClusters() : Promise.resolve([]),
  ]);

  const gate = latestGate(gates);
  const candidateNdcg = gate?.metrics?.candidate_ndcg;
  const baselineNdcg = gate?.metrics?.baseline_ndcg;
  const ndcg =
    typeof candidateNdcg === "number"
      ? candidateNdcg
      : typeof baselineNdcg === "number"
        ? baselineNdcg
        : null;
  const verdict = gate?.verdict ?? null;
  const latestGateTone: OverviewData["latestGateTone"] =
    verdict === "pass"
      ? "success"
      : verdict === "fail"
        ? "danger"
        : verdict === "inconclusive"
          ? "warning"
          : "neutral";
  const gateStatuses: string[] = [];
  if (verdict) gateStatuses.push(verdict);
  if (gate?.status) gateStatuses.push(gate.status);
  const latestGateStatus = [...new Set(gateStatuses)].join(" / ");

  return {
    openCases: openCaseItems.length,
    activeRulesets: rulesets.filter((ruleset) => Boolean(ruleset.active_ruleset_version)).length,
    runningExperiments: experiments.filter((experiment) => experiment.status === "running").length,
    latestNdcg: ndcg === null ? "—" : ndcg.toFixed(3),
    latestGateStatus,
    latestGateTone,
    pendingAttributions: clusters.filter((cluster) => cluster.status === "open").length,
    pendingSuggestions: ruleSuggestions.filter(
      (suggestion) =>
        !["accepted", "dismissed", "failed"].includes(String(suggestion.status ?? "ready")),
    ).length,
    activeAlerts: alerts.filter((alert) => alert.status === "open").length,
    recentRuns: autopilotRuns.slice(0, 5),
  };
};

const { data, loading, error, run } = useAsyncData(loader, EMPTY_OVERVIEW);

const quickLinks = computed(() => {
  const links: Array<{ module: EnabledModule; to: string; label: string }> = [
    { module: "eval", to: "/eval/projects", label: t("overview.health.quickEval") },
    { module: "cases", to: "/cases/clusters", label: t("overview.health.quickCases") },
    { module: "rules", to: "/rules/rulesets", label: t("overview.health.quickRules") },
    { module: "experiments", to: "/experiments/list", label: t("overview.health.quickExperiments") },
  ];
  return links.filter((link) => tenant.isModuleEnabled(link.module));
});

onMounted(run);
</script>

<template>
  <div class="sl-stack" data-test="overview-page">
    <PageHeader
      :eyebrow="t('overview.health.eyebrow')"
      :title="t('overview.health.title')"
      :subtitle="t('overview.health.subtitle')"
    >
      <template #actions>
        <router-link class="sl-button sl-button--secondary sl-button--sm" to="/overview/autopilot">
          {{ t("nav.sidebar.overview.autopilot") }}
        </router-link>
      </template>
    </PageHeader>

    <AppSkeleton v-if="loading" variant="card" :rows="4" />
    <ErrorState
      v-else-if="error"
      :title="t('common.loadingFailed')"
      :description="t('overview.health.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="run"
    />
    <template v-else>
      <div class="sl-grid">
        <MetricTile
          :label="t('overview.health.kpiOpenCases')"
          :value="data.openCases"
          :hint="t('overview.health.kpiOpenCasesHint')"
          tone="warning"
          data-test="kpi-open-cases"
        />
        <MetricTile
          :label="t('overview.health.kpiActiveRulesets')"
          :value="data.activeRulesets"
          :hint="t('overview.health.kpiActiveRulesetsHint')"
          tone="success"
          data-test="kpi-active-rulesets"
        />
        <MetricTile
          :label="t('overview.health.kpiRunningExperiments')"
          :value="data.runningExperiments"
          :hint="t('overview.health.kpiRunningExperimentsHint')"
          tone="accent"
          data-test="kpi-running-experiments"
        />
        <MetricTile
          :label="t('overview.health.kpiEvalNdcg')"
          :value="data.latestNdcg"
          :hint="data.latestGateStatus || t('overview.health.kpiNoGate')"
          :tone="data.latestGateTone"
          data-test="kpi-eval"
        />
      </div>

      <section class="sl-card sl-stack" data-test="ai-action-inbox">
        <div>
          <h2 class="sl-card__title">{{ t("overview.health.inboxTitle") }}</h2>
          <p class="sl-card__description">{{ t("overview.health.inboxDescription") }}</p>
        </div>
        <div class="sl-grid">
          <div class="sl-metric" data-test="inbox-attributions">
            <span class="sl-metric__label">{{ t("overview.health.inboxAttributions") }}</span>
            <span class="sl-metric__value">{{ data.pendingAttributions }}</span>
          </div>
          <div class="sl-metric" data-test="inbox-suggestions">
            <span class="sl-metric__label">{{ t("overview.health.inboxSuggestions") }}</span>
            <span class="sl-metric__value">{{ data.pendingSuggestions }}</span>
          </div>
          <div class="sl-metric" data-test="inbox-alerts">
            <span class="sl-metric__label">{{ t("overview.health.inboxAlerts") }}</span>
            <span class="sl-metric__value">{{ data.activeAlerts }}</span>
          </div>
          <div class="sl-metric" data-test="inbox-autopilot">
            <span class="sl-metric__label">{{ t("overview.health.inboxAutopilot") }}</span>
            <span class="sl-metric__value">{{ data.recentRuns.length }}</span>
          </div>
        </div>
        <div v-if="data.recentRuns.length > 0" class="sl-stack" data-test="inbox-recent-runs">
          <h3 class="sl-card__title">{{ t("overview.health.inboxRecentRunsTitle") }}</h3>
          <ul class="sl-stack" style="list-style: none; margin: 0; padding: 0; gap: 8px">
            <li
              v-for="runItem in data.recentRuns"
              :key="runItem.run_id"
              class="sl-inline"
              style="justify-content: space-between"
            >
              <span class="length-chip" style="font-family: var(--font-mono); font-size: 12px">
                {{ runItem.run_id }}
              </span>
              <span class="sl-inline">
                <StatusBadge :label="runItem.status" tone="info" />
                <span style="font-size: 12px; color: var(--text-faint)">
                  {{ formatTime(runItem.created_at) }}
                </span>
              </span>
            </li>
          </ul>
        </div>
        <p v-else class="sl-card__description">{{ t("overview.health.inboxNoRuns") }}</p>
      </section>

      <section class="sl-card sl-stack">
        <div>
          <h2 class="sl-card__title">{{ t("overview.health.modulesTitle") }}</h2>
          <p class="sl-card__description">{{ t("overview.health.modulesDescription") }}</p>
        </div>
        <div class="sl-grid">
          <div
            v-for="module in tenant.enabledModules"
            :key="module"
            class="sl-card"
            :data-test="`enabled-module-${module}`"
          >
            <div class="sl-inline" style="justify-content: space-between">
              <strong>{{ t(`modules.${module}.name`) }}</strong>
              <StatusBadge :label="t('common.enabled')" tone="success" />
            </div>
            <p class="sl-card__description" style="margin-top: 6px">
              {{ t(`modules.${module}.description`) }}
            </p>
          </div>
        </div>
      </section>

      <section v-if="quickLinks.length > 0" class="sl-card sl-stack">
        <h2 class="sl-card__title">{{ t("overview.health.quickTitle") }}</h2>
        <div class="sl-inline">
          <router-link
            v-for="link in quickLinks"
            :key="link.to"
            class="sl-button sl-button--secondary sl-button--sm"
            :to="link.to"
          >
            {{ link.label }}
          </router-link>
        </div>
      </section>
    </template>
  </div>
</template>
