<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute } from "vue-router";
import { experimentsApi } from "../../api/client";
import { useProjectStore } from "../../stores/project";

const props = withDefaults(
  defineProps<{
    refreshKey?: number;
    openAlertCount?: number | null;
  }>(),
  {
    refreshKey: 0,
    openAlertCount: null,
  },
);

const { t } = useI18n();
const route = useRoute();
const projectStore = useProjectStore();
const fetchedAlertCount = ref(0);

const displayAlertCount = computed(() =>
  props.openAlertCount !== null ? props.openAlertCount : fetchedAlertCount.value,
);

const activeTab = computed<"list" | "metrics" | "guardrails" | "layers">(() => {
  if (route.path.startsWith("/experiments/metrics")) return "metrics";
  if (route.path.startsWith("/experiments/guardrails")) return "guardrails";
  if (route.path.startsWith("/experiments/layers")) return "layers";
  return "list";
});

async function loadOpenAlertCount() {
  try {
    const query = {
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      status: "open",
    };
    const items = await experimentsApi.listAlerts(query);
    fetchedAlertCount.value = Array.isArray(items) ? items.length : 0;
  } catch {
    fetchedAlertCount.value = 0;
  }
}

watch(
  [() => projectStore.activeProjectId, () => props.refreshKey],
  () => {
    void loadOpenAlertCount();
  },
);

onMounted(() => {
  void loadOpenAlertCount();
});
</script>

<template>
  <nav
    class="exp-center-tabs"
    role="tablist"
    :aria-label="t('ux.experiments.nav.center')"
    data-test="experiments-center-tabs"
  >
    <RouterLink
      to="/experiments/list"
      role="tab"
      class="exp-center-tab"
      :class="{ 'is-active': activeTab === 'list' }"
      :aria-selected="activeTab === 'list'"
      data-test="experiments-tab-list"
    >
      {{ t("ux.experiments.nav.tabList") }}
    </RouterLink>
    <RouterLink
      to="/experiments/metrics"
      role="tab"
      class="exp-center-tab"
      :class="{ 'is-active': activeTab === 'metrics' }"
      :aria-selected="activeTab === 'metrics'"
      data-test="experiments-tab-metrics"
    >
      {{ t("ux.experiments.nav.tabMetrics") }}
    </RouterLink>
    <RouterLink
      to="/experiments/guardrails"
      role="tab"
      class="exp-center-tab"
      :class="{ 'is-active': activeTab === 'guardrails' }"
      :aria-selected="activeTab === 'guardrails'"
      data-test="experiments-tab-guardrails"
    >
      <span>{{ t("ux.experiments.nav.tabGuardrails") }}</span>
      <span
        v-if="displayAlertCount > 0"
        class="exp-center-tab__badge"
        data-test="experiments-tab-guardrails-badge"
      >
        {{ displayAlertCount }}
      </span>
    </RouterLink>
    <RouterLink
      to="/experiments/layers"
      role="tab"
      class="exp-center-tab"
      :class="{ 'is-active': activeTab === 'layers' }"
      :aria-selected="activeTab === 'layers'"
      data-test="experiments-tab-layers"
    >
      {{ t("ux.experiments.nav.tabLayers") }}
    </RouterLink>
  </nav>
</template>

<style scoped>
.exp-center-tabs {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border-bottom: 1px solid var(--line);
  width: 100%;
  flex-wrap: wrap;
}

.exp-center-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 10px 14px;
  margin-bottom: -1px;
  border-bottom: 2px solid transparent;
  color: var(--text-muted);
  font-size: 13.5px;
  font-weight: 500;
  text-decoration: none;
  transition: color var(--motion), border-color var(--motion);
}

.exp-center-tab:hover {
  color: var(--text);
}

.exp-center-tab.is-active {
  color: var(--text);
  border-bottom-color: var(--text);
}

.exp-center-tab__badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: var(--radius-full);
  background: var(--danger);
  color: var(--surface);
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
}
</style>
