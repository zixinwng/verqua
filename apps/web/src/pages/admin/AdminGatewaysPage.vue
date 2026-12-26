<script setup lang="ts">
import {
  ElButton,
  ElMessage,
  ElTable,
  ElTableColumn,
  ElTabPane,
  ElTabs,
} from "element-plus";
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { platformApi, type GatewayNode } from "../../api/client";
import GatewayIntegrationPanel from "../../components/admin/GatewayIntegrationPanel.vue";
import { useProjectStore } from "../../stores/project";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const projectStore = useProjectStore();

const activeTab = ref<"integration" | "nodes">(
  route.query.tab === "nodes" ? "nodes" : "integration",
);
const gateways = ref<GatewayNode[]>([]);
const loading = ref(false);
const loadError = ref("");
const invalidatingId = ref<string | null>(null);

const activeProject = computed(() => {
  const slugParam =
    typeof route.query.project === "string" ? route.query.project.trim() : "";
  if (slugParam) {
    const matched = projectStore.projects.find(
      (p) => p.slug === slugParam || p.id === slugParam,
    );
    if (matched) return matched;
  }
  return projectStore.activeProject;
});

function statusLabel(status: string): string {
  return status === "online" ? t("adminGateways.online") : t("adminGateways.stale");
}

function formatVersions(node: GatewayNode): string {
  const entries = Object.entries(node.active_versions ?? {}).filter(
    ([, value]) => value !== null && value !== undefined && value !== "",
  );
  if (entries.length === 0) return "—";
  return entries.map(([key, value]) => `${key}: ${String(value)}`).join(" · ");
}

function formatFailOpen(node: GatewayNode): string {
  const rate = Number(node.fail_open_rate ?? 0);
  const percent = Number.isFinite(rate) ? (rate * 100).toFixed(2) : "0.00";
  return `${percent}% (${node.fail_open_count ?? 0}/${node.total_requests ?? 0})`;
}

async function loadGateways() {
  loading.value = true;
  loadError.value = "";
  try {
    gateways.value = await platformApi.listGateways();
  } catch {
    loadError.value = t("adminGateways.loadFailed");
  } finally {
    loading.value = false;
  }
}

async function invalidate(node: GatewayNode) {
  invalidatingId.value = node.id;
  try {
    await platformApi.invalidateGateway(node.id);
    ElMessage.success(t("adminGateways.invalidateSucceeded"));
  } catch {
    ElMessage.error(t("adminGateways.invalidateFailed"));
  } finally {
    invalidatingId.value = null;
  }
}

watch(
  () => route.query.tab,
  (tab) => {
    activeTab.value = tab === "nodes" ? "nodes" : "integration";
  },
);

watch(activeTab, (tab) => {
  if (route.query.tab !== tab) {
    void router.replace({
      query: { ...route.query, tab },
    });
  }
});

watch(
  () => route.query.project,
  (slug) => {
    if (typeof slug === "string" && slug.trim()) {
      const matched = projectStore.projects.find(
        (p) => p.slug === slug.trim() || p.id === slug.trim(),
      );
      if (matched && projectStore.activeProject?.id !== matched.id) {
        projectStore.setActiveProject(matched.id);
      }
    }
  },
);

onMounted(async () => {
  await loadGateways();
  if (typeof route.query.project === "string" && route.query.project.trim()) {
    const matched = projectStore.projects.find(
      (p) => p.slug === route.query.project || p.id === route.query.project,
    );
    if (matched) projectStore.setActiveProject(matched.id);
  }
});
</script>

<template>
  <div class="sl-stack" data-test="admin-gateways-page">
    <PageHeader
      :eyebrow="t('nav.top.admin')"
      :title="t('adminGateways.title')"
      :subtitle="t('adminGateways.subtitle')"
    />

    <ElTabs v-model="activeTab" data-test="admin-gateways-tabs">
      <ElTabPane :label="t('adminGateways.tabs.integration')" name="integration">
        <GatewayIntegrationPanel :project="activeProject" :gateways="gateways" />
      </ElTabPane>

      <ElTabPane :label="t('adminGateways.tabs.nodes')" name="nodes">
        <div class="sl-stack">
          <div class="sl-inline sl-inline--between gateways-toolbar">
            <p v-if="loadError" class="sl-form-error" role="alert">{{ loadError }}</p>
            <span />
            <ElButton :loading="loading" data-test="gateways-refresh" @click="loadGateways">
              {{ t("adminGateways.refreshAction") }}
            </ElButton>
          </div>

          <section class="sl-card">
            <ElTable v-loading="loading" :data="gateways" data-test="admin-gateways-table">
              <ElTableColumn :label="t('adminGateways.colStatus')" width="100">
                <template #default="{ row }">
                  <StatusBadge
                    :label="statusLabel(row.status)"
                    :tone="row.status === 'online' ? 'success' : 'warning'"
                  />
                </template>
              </ElTableColumn>
              <ElTableColumn prop="node_id" :label="t('adminGateways.colNode')" min-width="130" />
              <ElTableColumn prop="host" :label="t('adminGateways.colHost')" min-width="150" />
              <ElTableColumn :label="t('adminGateways.colProjects')" min-width="140">
                <template #default="{ row }">
                  {{ (row.project_slugs ?? []).join(", ") || "—" }}
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('adminGateways.colVersions')" min-width="220">
                <template #default="{ row }">{{ formatVersions(row as GatewayNode) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('adminGateways.colFailOpen')" min-width="150">
                <template #default="{ row }">{{ formatFailOpen(row as GatewayNode) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('adminGateways.colHeartbeat')" min-width="170">
                <template #default="{ row }">{{ formatTime(row.last_heartbeat_at) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('adminGateways.colActions')" width="140">
                <template #default="{ row }">
                  <ElButton
                    size="small"
                    :loading="invalidatingId === row.id"
                    :data-test="`gateway-invalidate-${row.id}`"
                    @click="invalidate(row as GatewayNode)"
                  >
                    {{
                      invalidatingId === row.id
                        ? t("adminGateways.invalidating")
                        : t("adminGateways.invalidateAction")
                    }}
                  </ElButton>
                </template>
              </ElTableColumn>
              <template #empty>
                <span>{{ t("adminGateways.empty") }}</span>
              </template>
            </ElTable>
          </section>
        </div>
      </ElTabPane>
    </ElTabs>
  </div>
</template>

<style scoped>
.gateways-toolbar {
  flex-wrap: wrap;
}
</style>
