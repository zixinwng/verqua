<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { casesApi, evalApi, experimentsApi, rulesApi, type EnabledModule } from "../api/client";
import { useTenantStore } from "../stores/tenant";
import AppSkeleton from "../ui-kit/AppSkeleton.vue";
import ErrorState from "../ui-kit/ErrorState.vue";
import PageHeader from "../ui-kit/PageHeader.vue";
import StatusBadge from "../ui-kit/StatusBadge.vue";
import { useAsyncData } from "../composables/useAsyncData";

const { t } = useI18n();
const tenant = useTenantStore();

const projects = ref(0);
const openCases = ref(0);
const rulesets = ref(0);
const experiments = ref(0);

const loader = async () => {
  const enabled = tenant.enabledModules;
  const [evalCount, caseCount, ruleCount, expCount] = await Promise.all([
    enabled.includes("eval") ? evalApi.listProjects().then((items) => items.length) : Promise.resolve(0),
    enabled.includes("cases") ? casesApi.listCases({ limit: 1 }).then((items) => items.length) : Promise.resolve(0),
    enabled.includes("rules") ? rulesApi.listRulesets().then((items) => items.length) : Promise.resolve(0),
    enabled.includes("experiments")
      ? experimentsApi.listExperiments().then((items) => items.length)
      : Promise.resolve(0),
  ]);
  projects.value = evalCount;
  openCases.value = caseCount;
  rulesets.value = ruleCount;
  experiments.value = expCount;
  return true;
};

const { loading, error, run } = useAsyncData(loader, false);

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
        <div class="sl-card sl-metric">
          <span class="sl-metric__label">{{ t("overview.health.kpiProjects") }}</span>
          <span class="sl-metric__value" data-test="kpi-projects">{{ projects }}</span>
        </div>
        <div class="sl-card sl-metric">
          <span class="sl-metric__label">{{ t("overview.health.kpiOpenCases") }}</span>
          <span class="sl-metric__value" data-test="kpi-cases">{{ openCases }}</span>
        </div>
        <div class="sl-card sl-metric">
          <span class="sl-metric__label">{{ t("overview.health.kpiActiveRulesets") }}</span>
          <span class="sl-metric__value" data-test="kpi-rulesets">{{ rulesets }}</span>
        </div>
        <div class="sl-card sl-metric">
          <span class="sl-metric__label">{{ t("overview.health.kpiRunningExperiments") }}</span>
          <span class="sl-metric__value" data-test="kpi-experiments">{{ experiments }}</span>
        </div>
      </div>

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
