<script setup lang="ts">
import { ElButton, ElDialog, ElDropdownItem, ElMessage, ElTable, ElTableColumn, ElSelect, ElOption } from "element-plus";;
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import {
  experimentsApi,
  type Experiment,
  type ExperimentAlert,
} from "../../api/client";
import ExperimentsCenterTabs from "../../components/experiments/ExperimentsCenterTabs.vue";
import { useAsyncData } from "../../composables/useAsyncData";
import { useProjectStore } from "../../stores/project";
import { useTenantStore } from "../../stores/tenant";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import RowActionsMenu from "../../ui-kit/RowActionsMenu.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import FilterBar from "../../ui-kit/FilterBar.vue";
import { formatTime } from "../../utils/format";
import {
  formatAlertTypeLabel,
  formatDecisionLabel,
  formatSeverityLabel,
  formatStatusLabel,
} from "../../utils/labels";

const { t } = useI18n();
const projectStore = useProjectStore();
const tenant = useTenantStore();

const statusFilter = ref("");
const severityFilter = ref("");
const actionBusyId = ref("");
const pauseDialogVisible = ref(false);
const pauseAlert = ref<ExperimentAlert | null>(null);
const pauseReason = ref("");
const pauseError = ref("");
const pauseSubmitting = ref(false);
const tabsRefreshKey = ref(0);

interface GuardrailData {
  experiments: Experiment[];
  alerts: ExperimentAlert[];
}

async function loadGuardrails(): Promise<GuardrailData> {
  const scopeQuery = projectStore.activeProjectId
    ? { project_id: projectStore.activeProjectId }
    : {};
  const alertQuery = {
    ...scopeQuery,
    ...(statusFilter.value ? { status: statusFilter.value } : {}),
    ...(severityFilter.value ? { severity: severityFilter.value } : {}),
  };
  const [experiments, alerts] = await Promise.all([
    experimentsApi.listExperiments(scopeQuery),
    experimentsApi.listAlerts(alertQuery),
  ]);
  return { experiments, alerts };
}

const state = useAsyncData(loadGuardrails, {
  experiments: [] as Experiment[],
  alerts: [] as ExperimentAlert[],
} satisfies GuardrailData);

const experimentNames = computed(() => {
  const map = new Map<string, string>();
  for (const experiment of state.data.value.experiments) {
    map.set(experiment.id, experiment.name);
  }
  return map;
});

function experimentName(id: unknown): string {
  if (typeof id !== "string" || !id) return "—";
  return experimentNames.value.get(id) ?? id;
}

function severityTone(severity: unknown): StatusTone {
  if (severity === "critical" || severity === "high") return "danger";
  if (severity === "warning" || severity === "medium") return "warning";
  if (severity === "info" || severity === "low") return "info";
  return "neutral";
}

function statusTone(status: unknown): StatusTone {
  if (status === "open") return "danger";
  if (status === "acknowledged") return "warning";
  if (status === "resolved") return "success";
  return "neutral";
}

async function acknowledgeAlert(alert: ExperimentAlert | Record<string, unknown>) {
  const target = alert as ExperimentAlert;
  actionBusyId.value = target.id;
  try {
    await experimentsApi.updateAlert(target.id, { status: "acknowledged" });
    ElMessage.success(t("experiments.guardrails.ackDone"));
    tabsRefreshKey.value += 1;
    await state.run();
  } catch {
    ElMessage.error(t("experiments.guardrails.actionFailed"));
  } finally {
    actionBusyId.value = "";
  }
}

async function resolveAlert(alert: ExperimentAlert | Record<string, unknown>) {
  const target = alert as ExperimentAlert;
  actionBusyId.value = target.id;
  try {
    await experimentsApi.updateAlert(target.id, { status: "resolved" });
    ElMessage.success(t("experiments.guardrails.resolveDone"));
    tabsRefreshKey.value += 1;
    await state.run();
  } catch {
    ElMessage.error(t("experiments.guardrails.actionFailed"));
  } finally {
    actionBusyId.value = "";
  }
}

function openPauseDialog(alert: ExperimentAlert | Record<string, unknown>) {
  pauseAlert.value = alert as ExperimentAlert;
  pauseReason.value = "";
  pauseError.value = "";
  pauseDialogVisible.value = true;
}

async function submitPauseFromAlert() {
  const alert = pauseAlert.value;
  if (!alert) return;
  const reason = pauseReason.value.trim();
  if (!reason) {
    pauseError.value = t("experiments.detail.reasonRequired");
    return;
  }
  pauseSubmitting.value = true;
  pauseError.value = "";
  try {
    await experimentsApi.pauseExperimentFromAlert(alert.id, { reason });
    pauseDialogVisible.value = false;
    ElMessage.success(t("experiments.guardrails.pauseDone"));
    tabsRefreshKey.value += 1;
    await state.run();
  } catch {
    pauseError.value = t("experiments.guardrails.pauseFailed");
  } finally {
    pauseSubmitting.value = false;
  }
}

watch(
  () => projectStore.activeProjectId,
  () => {
    void state.run();
  },
);

watch([statusFilter, severityFilter], () => {
  void state.run();
});

onMounted(async () => {
  if (!projectStore.loaded) await projectStore.load();
  await state.run();
});
</script>

<template>
  <div class="sl-stack" data-test="experiments-guardrails-page">
    <PageHeader
      :eyebrow="t('nav.top.evaluation')"
      :title="t('experiments.guardrails.title')"
      :subtitle="t('experiments.guardrails.subtitle')"
    />
    <ExperimentsCenterTabs :refresh-key="tabsRefreshKey" />
    <div class="sl-card sl-inline sl-wrap" data-test="dual-defense-guardrails-banner">
      <span class="sl-field__hint">{{ t("nav.sidebar.evaluation.dualDefenseGuardrails") }}</span>
      <RouterLink
        v-if="tenant.isModuleEnabled('eval')"
        to="/eval/gates"
        data-test="dual-defense-to-gates"
      >
        {{ t("nav.sidebar.evaluation.dualDefenseToGates") }}
      </RouterLink>
    </div>
    <FilterBar>
      <ElSelect
        v-model="statusFilter"
        data-test="guardrails-status-filter"
        size="small"
        class="sl-w-md"
        :empty-values="[undefined, null]"
        :placeholder="t('experiments.guardrails.filterAll')"
      >
        <ElOption value="" :label="t('experiments.guardrails.filterAll')" />
        <ElOption value="open" :label="t('experiments.guardrails.statuses.open')" />
        <ElOption value="acknowledged" :label="t('experiments.guardrails.statuses.acknowledged')" />
        <ElOption value="resolved" :label="t('experiments.guardrails.statuses.resolved')" />
      </ElSelect>
      <ElSelect
        v-model="severityFilter"
        data-test="guardrails-severity-filter"
        size="small"
        class="sl-w-md"
        :empty-values="[undefined, null]"
        :placeholder="t('experiments.guardrails.filterAll')"
      >
        <ElOption value="" :label="t('experiments.guardrails.filterAll')" />
        <ElOption value="critical" :label="t('experiments.guardrails.severities.critical')" />
        <ElOption value="high" :label="t('experiments.guardrails.severities.high')" />
        <ElOption value="medium" :label="t('experiments.guardrails.severities.medium')" />
        <ElOption value="low" :label="t('experiments.guardrails.severities.low')" />
      </ElSelect>
    </FilterBar>
    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('experiments.guardrails.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <ElTable
      v-else
      :data="state.data.value.alerts"
      v-loading="state.loading.value"
      row-key="id"
      :empty-text="t('experiments.guardrails.empty')"
      data-test="experiments-guardrails-table"
      style="width: 100%"
    >
      <ElTableColumn :label="t('experiments.guardrails.colExperiment')" min-width="180" fixed="left">
        <template #default="{ row }">
          <RouterLink
            :to="`/experiments/${row.experiment_id}`"
            :data-test="`guardrail-detail-link-${row.id}`"
          >
            {{ experimentName(row.experiment_id) }}
          </RouterLink>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('experiments.guardrails.colAlert')" min-width="200">
        <template #default="{ row }">
          <span :title="row.alert_type">{{ formatAlertTypeLabel(row.alert_type) }}</span>
          <code class="sl-field__hint">{{ row.alert_type }}</code>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('experiments.guardrails.colSeverity')" width="140">
        <template #default="{ row }">
          <StatusBadge
            :label="`${formatSeverityLabel(row.severity)} (${row.severity})`"
            :tone="severityTone(row.severity)"
          />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('experiments.guardrails.colVariant')" width="120">
        <template #default="{ row }">{{ row.variant_key ?? "—" }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('experiments.guardrails.colMessage')" min-width="240">
        <template #default="{ row }">{{ row.message }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('experiments.guardrails.colSuggested')" width="160">
        <template #default="{ row }">
          <span v-if="row.suggested_conclusion">
            {{ formatDecisionLabel(row.suggested_conclusion) }}
            <code class="sl-field__hint">{{ row.suggested_conclusion }}</code>
          </span>
          <span v-else>—</span>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('experiments.guardrails.colStatus')" width="150">
        <template #default="{ row }">
          <StatusBadge
            :label="`${formatStatusLabel(row.status)} (${row.status})`"
            :tone="statusTone(row.status)"
          />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('experiments.guardrails.colCreatedAt')" width="180">
        <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('experiments.guardrails.colActions')" min-width="260" fixed="right">
        <template #default="{ row }">
          <div class="sl-table-actions guardrail-row-actions">
            <ElButton
              tag="router-link"
              size="small"
              :to="`/experiments/${row.experiment_id}`"
              :data-test="`guardrail-view-${row.id}`"
            >
              {{ t("experiments.guardrails.viewDetail") }}
            </ElButton>
            <ElButton
              v-if="row.status === 'open'"
              size="small"
              type="primary"
              :loading="actionBusyId === row.id"
              :data-test="`guardrail-ack-${row.id}`"
              @click="acknowledgeAlert(row)"
            >
              {{ t("experiments.guardrails.ackAction") }}
            </ElButton>
            <ElButton
              v-else-if="row.status === 'acknowledged'"
              size="small"
              type="primary"
              :loading="actionBusyId === row.id"
              :data-test="`guardrail-resolve-${row.id}`"
              @click="resolveAlert(row)"
            >
              {{ t("experiments.guardrails.resolveAction") }}
            </ElButton>
            <RowActionsMenu
              v-if="row.status === 'open'"
              :test-id="`guardrail-more-${row.id}`"
            >
              <ElDropdownItem
                :data-test="`guardrail-resolve-${row.id}`"
                @click="resolveAlert(row)"
              >
                {{ t("experiments.guardrails.resolveAction") }}
              </ElDropdownItem>
              <ElDropdownItem
                divided
                class="is-danger"
                :data-test="`guardrail-pause-${row.id}`"
                @click="openPauseDialog(row)"
              >
                {{ t("experiments.guardrails.pauseAction") }}
              </ElDropdownItem>
            </RowActionsMenu>
            <ElButton
              v-else-if="row.status !== 'resolved'"
              size="small"
              type="danger"
              plain
              :data-test="`guardrail-pause-${row.id}`"
              @click="openPauseDialog(row)"
            >
              {{ t("experiments.guardrails.pauseAction") }}
            </ElButton>
          </div>
        </template>
      </ElTableColumn>
    </ElTable>

    <ElDialog
      v-model="pauseDialogVisible"
      :title="t('experiments.guardrails.pauseDialogTitle')"
      width="480px"
      align-center
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="guardrail-pause-dialog">
        <p class="sl-card__description">
          {{ t("experiments.guardrails.pauseDialogHint", { name: experimentName(pauseAlert?.experiment_id) }) }}
        </p>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("experiments.detail.reasonLabel") }}</span>
          <textarea
            v-model="pauseReason"
            class="sl-textarea"
            :placeholder="t('experiments.guardrails.pauseReasonPlaceholder')"
            data-test="guardrail-pause-reason"
          />
        </label>
        <p v-if="pauseError" class="sl-form-error" role="alert" data-test="guardrail-pause-error">
          {{ pauseError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="pauseDialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="pauseSubmitting"
          data-test="guardrail-pause-confirm"
          @click="submitPauseFromAlert"
        >
          {{ t("common.confirm") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.guardrail-row-actions {
  justify-content: flex-end;
}
</style>
