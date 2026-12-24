<script setup lang="ts">
import { ArrowRight } from "@element-plus/icons-vue";
import { ElIcon } from "element-plus";
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  casesApi,
  evalApi,
  experimentsApi,
  platformApi,
  rulesApi,
  type AutopilotRun,
  type ChangeRequest,
  type EnabledModule,
  type EvalGateRun,
  type PipelineVersion,
  type RuleRelease,
} from "../api/client";
import { canAccessAdmin } from "../navigation";
import { useAuthStore } from "../stores/auth";
import { useProjectStore } from "../stores/project";
import { useTenantStore } from "../stores/tenant";
import LlmFallbackBanner from "../components/LlmFallbackBanner.vue";
import AppSkeleton from "../ui-kit/AppSkeleton.vue";
import ErrorState from "../ui-kit/ErrorState.vue";
import MetricTile from "../ui-kit/MetricTile.vue";
import PageHeader from "../ui-kit/PageHeader.vue";
import StatusBadge from "../ui-kit/StatusBadge.vue";
import { useAsyncData } from "../composables/useAsyncData";
import { formatTime } from "../utils/format";
import { formatStatusLabel } from "../utils/labels";
import { recommendNextAction } from "../utils/nextAction";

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
  pendingPipelineReleases: number;
  pendingRulesetReleases: number;
  pendingChangeRequests: number;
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
  pendingPipelineReleases: 0,
  pendingRulesetReleases: 0,
  pendingChangeRequests: 0,
  recentRuns: [],
};

const MODULE_ROUTES: Record<EnabledModule, string> = {
  eval: "/eval/rounds",
  cases: "/cases/overview",
  rules: "/rules/rulesets",
  experiments: "/experiments/list",
};

const { t } = useI18n();
const tenant = useTenantStore();
const projectStore = useProjectStore();
const auth = useAuthStore();
const overviewScope = ref<"project" | "all">("project");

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
  const canViewChangeRequests = canAccessAdmin(auth.role);

  const scopedProjectId =
    overviewScope.value === "project" && projectStore.activeProjectId
      ? projectStore.activeProjectId
      : undefined;
  const scopeQuery = scopedProjectId ? { project_id: scopedProjectId } : {};

  const [
    gates,
    openCaseItems,
    rulesets,
    ruleSuggestions,
    autopilotRuns,
    experiments,
    alerts,
    clusters,
    pendingPipelineItems,
    pendingRulesetItems,
    pendingChangeRequestItems,
  ] = await Promise.all([
    canEval ? evalApi.listGates(scopeQuery) : Promise.resolve([] as EvalGateRun[]),
    canCases ? casesApi.listCases({ status: "open", limit: 500, ...scopeQuery }) : Promise.resolve([]),
    canRules ? rulesApi.listRulesets(scopeQuery) : Promise.resolve([]),
    canRules ? rulesApi.listAiSuggestions(scopeQuery) : Promise.resolve([]),
    canRules ? rulesApi.listAutopilotRuns(scopeQuery) : Promise.resolve([]),
    canExperiments ? experimentsApi.listExperiments(scopeQuery) : Promise.resolve([]),
    canExperiments ? experimentsApi.listAlerts(scopeQuery) : Promise.resolve([]),
    canCases ? casesApi.listClusters(scopeQuery) : Promise.resolve([]),
    canRules
      ? rulesApi
          .listPipelineReleases({ status: "pending_approval", ...scopeQuery })
          .catch(() => [] as PipelineVersion[])
      : Promise.resolve([] as PipelineVersion[]),
    canRules
      ? rulesApi
          .listReleases({ status: "pending_approval", ...scopeQuery })
          .catch(() => [] as RuleRelease[])
      : Promise.resolve([] as RuleRelease[]),
    canViewChangeRequests
      ? platformApi
          .listChangeRequests({ status: "pending", limit: 100 })
          .catch(() => [] as ChangeRequest[])
      : Promise.resolve([] as ChangeRequest[]),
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
  if (verdict) gateStatuses.push(formatStatusLabel(verdict));
  if (gate?.status) gateStatuses.push(formatStatusLabel(gate.status));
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
    pendingPipelineReleases: pendingPipelineItems.filter(
      (item) => item.status === "pending_approval",
    ).length,
    pendingRulesetReleases: pendingRulesetItems.filter(
      (item) => item.status === "pending_approval",
    ).length,
    pendingChangeRequests: pendingChangeRequestItems.filter(
      (item) => item.status === "pending",
    ).length,
    recentRuns: autopilotRuns.slice(0, 5),
  };
};

const { data, loading, error, run } = useAsyncData(loader, EMPTY_OVERVIEW);

const quickLinks = computed(() => {
  const links: Array<{ module: EnabledModule; to: string; label: string }> = [
    { module: "eval", to: "/eval/rounds", label: t("overview.health.quickEval") },
    { module: "cases", to: "/cases/overview", label: t("overview.health.quickCases") },
    { module: "rules", to: "/rules/rulesets", label: t("overview.health.quickRules") },
    { module: "experiments", to: "/experiments/list", label: t("overview.health.quickExperiments") },
  ];
  return links.filter((link) => tenant.isModuleEnabled(link.module));
});

const rulesEnabled = computed(() => tenant.isModuleEnabled("rules"));
const isAdmin = computed(() => canAccessAdmin(auth.role));
const pendingReleaseChanges = computed(
  () =>
    data.value.pendingPipelineReleases +
    data.value.pendingRulesetReleases +
    data.value.pendingChangeRequests,
);
const pendingRuleReleases = computed(
  () => data.value.pendingPipelineReleases + data.value.pendingRulesetReleases,
);
const pendingTotal = computed(
  () =>
    data.value.pendingAttributions +
    data.value.pendingSuggestions +
    data.value.activeAlerts +
    pendingReleaseChanges.value,
);

const nextAction = computed(() =>
  recommendNextAction({
    alertsCount: data.value.activeAlerts,
    suggestionsCount: data.value.pendingSuggestions,
    attributionsCount: data.value.pendingAttributions,
    recentRunsCount: data.value.recentRuns.length,
  }),
);

onMounted(run);
watch([() => projectStore.activeProjectId, overviewScope], () => {
  void run();
});
</script>

<template>
  <div class="overview" data-test="overview-page">
    <PageHeader
      :eyebrow="t('overview.health.eyebrow')"
      :title="t('overview.health.title')"
      :subtitle="t('overview.health.subtitle')"
    >
      <template #actions>
        <div class="sl-toolbar overview__toolbar">
          <select
            v-model="overviewScope"
            class="sl-select overview__scope-select"
            data-test="overview-scope-toggle"
          >
            <option value="project">{{ t("projectScope.currentProject") }}</option>
            <option value="all">{{ t("projectScope.allProjects") }}</option>
          </select>
          <router-link class="sl-button sl-button--secondary sl-button--md" to="/overview/autopilot">
            {{ t("nav.sidebar.overview.autopilot") }}
            <ElIcon :size="14" aria-hidden="true"><ArrowRight /></ElIcon>
          </router-link>
        </div>
      </template>
    </PageHeader>

    <LlmFallbackBanner />

    <AppSkeleton v-if="loading" variant="card" :rows="4" />
    <ErrorState
      v-else-if="error"
      :title="t('common.loadingFailed')"
      :description="t('overview.health.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="run"
    />
    <template v-else>
      <div class="overview__metrics">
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

      <section class="sl-card overview__next-action" data-test="overview-next-action">
        <div class="sl-section-head">
          <div>
            <p class="sl-section-head__sub">{{ t("loop.overviewNextActionLabel") }}</p>
            <h2 class="sl-section-head__title">{{ nextAction.title }}</h2>
            <p class="sl-card__description">{{ nextAction.description }}</p>
          </div>
          <router-link
            class="sl-button sl-button--primary sl-button--md"
            :to="nextAction.to"
            data-test="overview-next-action-cta"
          >
            {{ nextAction.ctaLabel }}
          </router-link>
        </div>
      </section>

      <div class="overview__grid">
        <section class="sl-card overview__inbox" data-test="ai-action-inbox">
          <header class="overview__section-head">
            <div>
              <h2 class="sl-card__title">{{ t("overview.health.inboxTitle") }}</h2>
              <p class="sl-card__description">{{ t("overview.health.inboxDescription") }}</p>
            </div>
            <span class="overview__pending" :class="{ 'is-clear': pendingTotal === 0 }">
              {{ pendingTotal }}
            </span>
          </header>

          <div class="overview__queue">
            <router-link
              class="queue-row"
              :class="{ 'is-idle': data.pendingAttributions === 0 }"
              :to="{ path: '/cases/clusters', query: { queue: 'pending_attribution' } }"
              data-test="inbox-attributions"
            >
              <span class="queue-row__main">
                <span class="queue-row__label">{{ t("overview.health.inboxAttributions") }}</span>
                <span class="queue-row__hint">{{ t("overview.health.inboxAttributionsHint") }}</span>
              </span>
              <span class="queue-row__value">{{ data.pendingAttributions }}</span>
              <ElIcon class="queue-row__arrow" :size="14" aria-hidden="true"><ArrowRight /></ElIcon>
            </router-link>

            <router-link
              class="queue-row"
              :class="{ 'is-idle': data.pendingSuggestions === 0 }"
              to="/overview/autopilot"
              data-test="inbox-suggestions"
            >
              <span class="queue-row__main">
                <span class="queue-row__label">{{ t("overview.health.inboxSuggestions") }}</span>
                <span class="queue-row__hint">{{ t("overview.health.inboxSuggestionsHint") }}</span>
              </span>
              <span class="queue-row__value">{{ data.pendingSuggestions }}</span>
              <ElIcon class="queue-row__arrow" :size="14" aria-hidden="true"><ArrowRight /></ElIcon>
            </router-link>

            <router-link
              class="queue-row"
              :class="{ 'is-idle': data.activeAlerts === 0 }"
              to="/experiments/guardrails"
              data-test="inbox-alerts"
            >
              <span class="queue-row__main">
                <span class="queue-row__label">{{ t("overview.health.inboxAlerts") }}</span>
                <span class="queue-row__hint">{{ t("overview.health.inboxAlertsHint") }}</span>
              </span>
              <span class="queue-row__value">{{ data.activeAlerts }}</span>
              <ElIcon class="queue-row__arrow" :size="14" aria-hidden="true"><ArrowRight /></ElIcon>
            </router-link>

            <router-link
              class="queue-row"
              :class="{ 'is-idle': data.recentRuns.length === 0 }"
              to="/overview/autopilot"
              data-test="inbox-autopilot"
            >
              <span class="queue-row__main">
                <span class="queue-row__label">{{ t("overview.health.inboxAutopilot") }}</span>
                <span class="queue-row__hint">{{ t("overview.health.inboxAutopilotHint") }}</span>
              </span>
              <span class="queue-row__value">{{ data.recentRuns.length }}</span>
              <ElIcon class="queue-row__arrow" :size="14" aria-hidden="true"><ArrowRight /></ElIcon>
            </router-link>

            <div
              class="queue-row overview__approval-row"
              :class="{ 'is-idle': pendingReleaseChanges === 0 }"
              data-test="inbox-pending-approvals"
            >
              <span class="queue-row__main">
                <span class="queue-row__label">{{ t("overview.health.inboxPendingApprovals") }}</span>
                <span class="queue-row__hint">{{ t("overview.health.inboxPendingApprovalsHint") }}</span>
                <span class="overview__approval-links">
                  <router-link
                    v-if="rulesEnabled"
                    class="queue-row__link"
                    to="/rules/releases"
                    data-test="inbox-approvals-releases-link"
                  >
                    {{
                      t("overview.health.inboxPendingApprovalsReleases", {
                        count: pendingRuleReleases,
                      })
                    }}
                  </router-link>
                  <router-link
                    v-if="isAdmin"
                    class="queue-row__link"
                    to="/admin/approvals"
                    data-test="inbox-approvals-change-requests-link"
                  >
                    {{
                      t("overview.health.inboxPendingApprovalsChangeRequests", {
                        count: data.pendingChangeRequests,
                      })
                    }}
                  </router-link>
                </span>
              </span>
              <span class="queue-row__value" data-test="inbox-approvals-total">
                {{ pendingReleaseChanges }}
              </span>
              <ElIcon class="queue-row__arrow" :size="14" aria-hidden="true"><ArrowRight /></ElIcon>
            </div>
          </div>

          <div v-if="data.recentRuns.length > 0" class="overview__runs" data-test="inbox-recent-runs">
            <h3 class="overview__subhead">{{ t("overview.health.inboxRecentRunsTitle") }}</h3>
            <ul class="overview__run-list">
              <li v-for="runItem in data.recentRuns" :key="runItem.run_id" class="overview__run">
                <span class="overview__run-id">{{ runItem.run_id }}</span>
                <span class="overview__run-meta">
                  <StatusBadge :label="formatStatusLabel(runItem.status)" :title="runItem.status" tone="info" />
                  <span class="overview__run-time">{{ formatTime(runItem.created_at) }}</span>
                </span>
              </li>
            </ul>
          </div>
          <p v-else class="sl-card__description">{{ t("overview.health.inboxNoRuns") }}</p>
        </section>

        <div class="overview__side">
          <section class="sl-card overview__modules">
            <header class="overview__section-head overview__section-head--compact">
              <div>
                <h2 class="sl-card__title">{{ t("overview.health.modulesTitle") }}</h2>
                <p class="sl-card__description">{{ t("overview.health.modulesDescription") }}</p>
              </div>
            </header>
            <ul class="module-list">
              <li
                v-for="(module, index) in tenant.enabledModules"
                :key="module"
                :data-test="`enabled-module-${module}`"
              >
                <router-link class="module-row" :to="MODULE_ROUTES[module] ?? '/overview'">
                  <span class="module-row__index">{{ String(index + 1).padStart(2, "0") }}</span>
                  <span class="module-row__copy">
                    <strong>{{ t(`modules.${module}.name`) }}</strong>
                    <span>{{ t(`modules.${module}.description`) }}</span>
                  </span>
                  <StatusBadge :label="t('common.enabled')" tone="success" />
                </router-link>
              </li>
            </ul>
          </section>

          <section v-if="quickLinks.length > 0" class="sl-card overview__quick">
            <h2 class="sl-card__title">{{ t("overview.health.quickTitle") }}</h2>
            <div class="overview__quick-grid">
              <router-link
                v-for="link in quickLinks"
                :key="link.to"
                class="quick-link"
                :to="link.to"
              >
                <span>{{ link.label }}</span>
                <ElIcon :size="14" aria-hidden="true"><ArrowRight /></ElIcon>
              </router-link>
            </div>
          </section>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.overview {
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
}

.overview__toolbar {
  flex-wrap: nowrap;
  align-items: center;
  gap: 8px;
}

.overview__scope-select {
  width: auto;
  min-width: 118px;
}

.overview__metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 1px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--line);
  overflow: hidden;
  box-shadow: var(--shadow-sm);
}

.overview__metrics :deep(.metric-tile) {
  border: none;
  border-radius: 0;
  box-shadow: none;
  background: var(--surface);
  padding: 20px 22px;
}

.overview__grid {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
  gap: var(--space-5);
  align-items: start;
}

.overview__inbox {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.overview__section-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.overview__section-head--compact {
  display: block;
}

.overview__pending {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 30px;
  height: 26px;
  padding: 0 10px;
  border-radius: var(--radius-full);
  border: 1px solid var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-on-tint);
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  flex: 0 0 auto;
}

.overview__pending.is-clear {
  background: var(--success-soft);
  color: var(--success-on-tint);
}

.overview__queue {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--line);
}

.queue-row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 13px 2px;
  border-bottom: 1px solid var(--line);
  color: var(--text);
  text-decoration: none;
  transition: background var(--motion), padding var(--motion);
}

.queue-row:hover {
  background: var(--surface-hover);
  padding-left: 8px;
  padding-right: 8px;
}

.queue-row:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
  border-radius: var(--radius-xs);
}

.queue-row__main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}

.queue-row__label {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text);
}

.queue-row__hint {
  font-size: 12px;
  color: var(--text-faint);
}

.queue-row__value {
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 600;
  letter-spacing: -0.03em;
  font-variant-numeric: tabular-nums;
  color: var(--accent-on-tint);
  min-width: 28px;
  text-align: right;
}

.queue-row.is-idle .queue-row__value {
  color: var(--text-faint);
}

.queue-row__arrow {
  color: var(--text-faint);
  flex: 0 0 auto;
}

.queue-row:hover .queue-row__arrow {
  color: var(--accent-on-tint);
}

.overview__approval-row {
  flex-wrap: wrap;
}

.overview__approval-links {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 4px;
}

.queue-row__link {
  font-size: 12px;
  font-weight: 600;
  color: var(--accent-on-tint);
  text-decoration: none;
}

.queue-row__link:hover {
  text-decoration: underline;
}

.queue-row__link:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
  border-radius: var(--radius-xs);
}

.overview__runs {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: var(--surface-raised);
}

.overview__subhead {
  margin: 0;
  font-family: var(--font-display);
  font-size: 13px;
  font-weight: 650;
  color: var(--text);
}

.overview__run-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.overview__run {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.overview__run-id {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text);
}

.overview__run-meta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.overview__run-time {
  font-size: 12px;
  color: var(--text-faint);
}

.overview__side {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

.overview__modules,
.overview__quick {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.module-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--line);
}

.module-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 0;
  border-bottom: 1px solid var(--line);
  color: var(--text);
  text-decoration: none;
  transition: background var(--motion);
}

.module-row:hover strong {
  color: var(--accent-on-tint);
}

.module-row:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}

.module-row__index {
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 400;
  color: var(--accent-on-tint);
  flex: 0 0 auto;
}

.module-row__copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}

.module-row__copy strong {
  font-family: var(--font-display);
  font-size: 14px;
  font-weight: 650;
  letter-spacing: -0.01em;
  transition: color var(--motion);
}

.module-row__copy span {
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-faint);
}

.overview__quick-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.quick-link {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text);
  font-size: 12.5px;
  font-weight: 550;
  text-decoration: none;
  transition: border-color var(--motion), background var(--motion), color var(--motion);
}

.quick-link:hover {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-on-tint);
}

.quick-link:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}

@media (max-width: 1020px) {
  .overview__grid {
    grid-template-columns: 1fr;
  }

  .overview__metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 560px) {
  .overview__metrics {
    grid-template-columns: 1fr;
  }

  .overview__quick-grid {
    grid-template-columns: 1fr;
  }

  .module-row {
    flex-wrap: wrap;
  }
}
</style>
