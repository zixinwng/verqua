<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElDrawer,
  ElMessage,
  ElTable,
  ElTableColumn,
} from "element-plus";
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";
import {
  casesApi,
  rulesApi,
  type AutopilotRun,
  type CaseCluster,
  type RuleSet,
  type RuleSuggestion,
} from "../api/client";
import { useAsyncData } from "../composables/useAsyncData";
import { useProjectStore } from "../stores/project";
import EmptyState from "../ui-kit/EmptyState.vue";
import ErrorState from "../ui-kit/ErrorState.vue";
import PageHeader from "../ui-kit/PageHeader.vue";
import StatusBadge from "../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../ui-kit/types";
import { formatTime, prettyJson } from "../utils/format";
import { formatStatusLabel } from "../utils/labels";

const { t } = useI18n();
const route = useRoute();
const projectStore = useProjectStore();

const projectQuery = () =>
  projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {};

const rulesetsState = useAsyncData(
  () => rulesApi.listRulesets(projectQuery()),
  [] as RuleSet[],
);
const clustersState = useAsyncData(
  () => casesApi.listClusters({ limit: 100, ...projectQuery() }),
  [] as CaseCluster[],
);
const runsState = useAsyncData(
  () => rulesApi.listAutopilotRuns(projectQuery()),
  [] as AutopilotRun[],
);
const suggestionsState = useAsyncData(
  () => rulesApi.listAiSuggestions(projectQuery()),
  [] as RuleSuggestion[],
);

const defaultClusterId =
  typeof route.query.cluster_id === "string" ? route.query.cluster_id : "";

const startVisible = ref(false);
const starting = ref(false);
const startError = ref("");
const startForm = reactive({
  rulesetId: "",
  clusterId: "",
  query: "",
  requestGate: true,
});

const detailVisible = ref(false);
const activeRun = ref<AutopilotRun | null>(null);
const detailError = ref("");
const busyRunId = ref("");

const POLLABLE_STATUSES = new Set([
  "queued",
  "generating",
  "validating",
  "previewing",
  "awaiting_adoption",
  "version_created",
  "waiting_gate",
]);

let pollTimer: ReturnType<typeof setInterval> | null = null;

const hasActiveRuns = computed(() => {
  if (runsState.data.value.some((run) => POLLABLE_STATUSES.has(String(run.status)))) {
    return true;
  }
  return Boolean(
    detailVisible.value &&
      activeRun.value &&
      POLLABLE_STATUSES.has(String(activeRun.value.status)),
  );
});

function stopPolling() {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function refreshActive() {
  await runsState.run();
  if (detailVisible.value && activeRun.value?.run_id) {
    try {
      activeRun.value = await rulesApi.getAutopilotRun(activeRun.value.run_id);
    } catch {
      // Keep last detail snapshot when polling fails transiently.
    }
  }
}

function syncPolling() {
  stopPolling();
  if (!hasActiveRuns.value) return;
  pollTimer = setInterval(() => {
    void refreshActive();
  }, 3000);
}

watch(hasActiveRuns, syncPolling);

function statusLabel(status: unknown): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `overview.autopilot.status.${status}`;
  const translated = t(key);
  return translated === key ? formatStatusLabel(status) : translated;
}

function statusTone(status: unknown): StatusTone {
  if (status === "completed") return "success";
  if (status === "cancelled") return "neutral";
  if (
    status === "generation_failed" ||
    status === "validation_failed" ||
    status === "preview_failed" ||
    status === "version_failed" ||
    status === "gate_failed"
  ) {
    return "danger";
  }
  if (status === "waiting_gate" || status === "awaiting_adoption") return "warning";
  if (status === "version_created") return "accent";
  return "info";
}

function stepStatusLabel(status: unknown): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `overview.autopilot.stepStatuses.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function stepStatusTone(status: unknown): StatusTone {
  if (status === "succeeded") return "success";
  if (status === "failed") return "danger";
  if (status === "running") return "accent";
  if (status === "skipped") return "neutral";
  return "info";
}

function suggestionStatusLabel(status: unknown): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `overview.autopilot.status.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function openStart() {
  startForm.rulesetId = rulesetsState.data.value[0]?.id ?? "";
  startForm.clusterId = defaultClusterId;
  startForm.query = "";
  startForm.requestGate = true;
  startError.value = "";
  startVisible.value = true;
}

async function submitStart() {
  startError.value = "";
  if (!startForm.rulesetId.trim()) {
    startError.value = t("overview.autopilot.rulesetRequired");
    return;
  }
  const clusterId = startForm.clusterId.trim();
  const query = startForm.query.trim();
  if (!clusterId && !query) {
    startError.value = t("overview.autopilot.contextRequired");
    return;
  }
  starting.value = true;
  try {
    await rulesApi.startAutopilotRun({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      ruleset_id: startForm.rulesetId.trim(),
      ...(clusterId ? { source_cluster_id: clusterId } : {}),
      ...(query ? { query } : {}),
      request_gate: startForm.requestGate,
    });
    startVisible.value = false;
    ElMessage.success(t("overview.autopilot.startSucceeded"));
    await runsState.run();
  } catch {
    startError.value = t("overview.autopilot.startFailed");
  } finally {
    starting.value = false;
  }
}

async function loadRunDetail(runId: string) {
  try {
    activeRun.value = await rulesApi.getAutopilotRun(runId);
    detailError.value = "";
  } catch {
    detailError.value = t("overview.autopilot.detailLoadFailed");
  }
}

async function openDetail(row: unknown) {
  const run = row as AutopilotRun;
  activeRun.value = run;
  detailVisible.value = true;
  detailError.value = "";
  if (run.run_id) await loadRunDetail(run.run_id);
}

async function resumeRun(row: unknown) {
  const run = row as AutopilotRun;
  if (!run.run_id) return;
  busyRunId.value = run.run_id;
  try {
    const updated = await rulesApi.resumeAutopilotRun(run.run_id, {});
    ElMessage.success(t("overview.autopilot.resumeDone"));
    if (detailVisible.value && activeRun.value?.run_id === run.run_id && updated) {
      activeRun.value = updated;
    }
    await runsState.run();
  } catch {
    ElMessage.error(t("overview.autopilot.resumeFailed"));
  } finally {
    busyRunId.value = "";
  }
}

async function cancelRun(row: unknown) {
  const run = row as AutopilotRun;
  if (!run.run_id) return;
  busyRunId.value = run.run_id;
  try {
    const updated = await rulesApi.cancelAutopilotRun(run.run_id);
    ElMessage.success(t("overview.autopilot.cancelDone"));
    if (detailVisible.value && activeRun.value?.run_id === run.run_id && updated) {
      activeRun.value = updated;
    }
    await runsState.run();
  } catch {
    ElMessage.error(t("overview.autopilot.cancelFailed"));
  } finally {
    busyRunId.value = "";
  }
}

async function loadAll() {
  if (!projectStore.loaded) await projectStore.load();
  await Promise.all([
    rulesetsState.run(),
    clustersState.run(),
    runsState.run(),
    suggestionsState.run(),
  ]);
  syncPolling();
}

watch(
  () => projectStore.activeProjectId,
  () => {
    void loadAll();
  },
);

onMounted(loadAll);
onBeforeUnmount(stopPolling);
</script>

<template>
  <div class="sl-stack" data-test="autopilot-page">
    <PageHeader
      :eyebrow="t('overview.autopilot.eyebrow')"
      :title="t('overview.autopilot.title')"
      :subtitle="t('overview.autopilot.subtitle')"
    >
      <template #actions>
        <ElButton type="primary" data-test="autopilot-start" @click="openStart">
          {{ t("overview.autopilot.startAction") }}
        </ElButton>
      </template>
    </PageHeader>
    <p class="sl-card__description">{{ t("overview.autopilot.runHint") }}</p>
    <p v-if="hasActiveRuns" class="sl-field__hint" data-test="autopilot-poll-hint">
      {{ t("overview.autopilot.pollHint") }}
    </p>

    <ErrorState
      v-if="runsState.error.value"
      :title="t('common.loadingFailed')"
      :description="t('overview.autopilot.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="loadAll"
    />
    <template v-else>
      <section class="sl-stack">
        <h2 class="sl-card__title">{{ t("overview.autopilot.runsTitle") }}</h2>
        <ElTable
          :data="runsState.data.value"
          v-loading="runsState.loading.value"
          row-key="run_id"
          :empty-text="t('overview.autopilot.emptyRuns')"
          style="width: 100%"
          data-test="autopilot-runs-table"
        >
          <ElTableColumn :label="t('overview.autopilot.colId')" width="150">
            <template #default="{ row }">
              <span style="font-family: var(--font-mono); font-size: 12px">
                {{ row.run_id }}
              </span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colSuggestion')" width="150">
            <template #default="{ row }">
              <span style="font-family: var(--font-mono); font-size: 12px">
                {{ row.suggestion_id ?? "—" }}
              </span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colRuleset')" width="150">
            <template #default="{ row }">
              {{ row.ruleset_id ?? "—" }}
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colStatus')" width="130">
            <template #default="{ row }">
              <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colCurrentStep')" width="130">
            <template #default="{ row }">{{ row.current_step ?? "—" }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colVersion')" width="150">
            <template #default="{ row }">
              <span style="font-family: var(--font-mono); font-size: 12px">
                {{ row.ruleset_version ?? "—" }}
              </span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colStart')" width="180">
            <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colActions')" min-width="280">
            <template #default="{ row }">
              <div class="sl-inline" style="flex-wrap: wrap">
                <ElButton
                  size="small"
                  :data-test="`autopilot-detail-${row.run_id}`"
                  @click="openDetail(row)"
                >
                  {{ t("overview.autopilot.viewDetail") }}
                </ElButton>
                <ElButton
                  size="small"
                  :loading="busyRunId === row.run_id"
                  :disabled="row.status === 'completed' || row.status === 'cancelled'"
                  :data-test="`autopilot-resume-${row.run_id}`"
                  @click="resumeRun(row)"
                >
                  {{
                    busyRunId === row.run_id
                      ? t("overview.autopilot.resuming")
                      : t("overview.autopilot.resumeAction")
                  }}
                </ElButton>
                <ElButton
                  size="small"
                  type="danger"
                  :loading="busyRunId === row.run_id"
                  :disabled="row.status === 'completed' || row.status === 'cancelled'"
                  :data-test="`autopilot-cancel-${row.run_id}`"
                  @click="cancelRun(row)"
                >
                  {{
                    busyRunId === row.run_id
                      ? t("overview.autopilot.cancelling")
                      : t("overview.autopilot.cancelAction")
                  }}
                </ElButton>
              </div>
            </template>
          </ElTableColumn>
          <template #empty>
            <EmptyState :title="t('overview.autopilot.emptyRuns')" />
          </template>
        </ElTable>
      </section>

      <section class="sl-stack">
        <h2 class="sl-card__title">{{ t("overview.autopilot.suggestionsTitle") }}</h2>
        <ElTable
          :data="suggestionsState.data.value"
          v-loading="suggestionsState.loading.value"
          row-key="suggestion_id"
          :empty-text="t('overview.autopilot.emptySuggestions')"
          style="width: 100%"
          data-test="autopilot-suggestions-table"
        >
          <ElTableColumn :label="t('common.id')" width="160">
            <template #default="{ row }">
              <span style="font-family: var(--font-mono); font-size: 12px">
                {{ row.suggestion_id }}
              </span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.suggestionsSourceCluster')" width="160">
            <template #default="{ row }">{{ row.source_cluster_id ?? "—" }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colRuleset')" width="150">
            <template #default="{ row }">{{ row.ruleset_id ?? "—" }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.suggestionsProvider')" width="150">
            <template #default="{ row }">{{ row.provider ?? "—" }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colStatus')" width="130">
            <template #default="{ row }">
              <StatusBadge
                :label="suggestionStatusLabel(row.status)"
                :tone="row.status === 'accepted' ? 'success' : row.status === 'dismissed' ? 'neutral' : 'warning'"
              />
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colCreated')" width="180">
            <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
          </ElTableColumn>
          <template #empty>
            <EmptyState :title="t('overview.autopilot.emptySuggestions')" />
          </template>
        </ElTable>
      </section>
    </template>

    <ElDialog
      v-model="startVisible"
      :title="t('overview.autopilot.startTitle')"
      width="560px"
      :close-on-click-modal="false"
      data-test="autopilot-start-dialog"
    >
      <div class="sl-stack">
        <p class="sl-card__description">{{ t("overview.autopilot.startDialogHint") }}</p>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("overview.autopilot.formRuleset") }}</span>
          <select
            v-model="startForm.rulesetId"
            class="sl-select"
            data-test="autopilot-form-ruleset"
          >
            <option value="">{{ t("overview.autopilot.formRulesetPlaceholder") }}</option>
            <option v-for="ruleset in rulesetsState.data.value" :key="ruleset.id" :value="ruleset.id">
              {{ ruleset.name }} ({{ ruleset.slug }})
            </option>
          </select>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("overview.autopilot.formCluster") }}</span>
          <select
            v-model="startForm.clusterId"
            class="sl-select"
            data-test="autopilot-form-cluster"
          >
            <option value="">{{ t("overview.autopilot.formClusterPlaceholder") }}</option>
            <option
              v-for="cluster in clustersState.data.value"
              :key="cluster.cluster_id"
              :value="cluster.cluster_id"
            >
              {{ cluster.title }} ({{ cluster.cluster_id }})
            </option>
          </select>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("overview.autopilot.formQuery") }}</span>
          <input
            v-model="startForm.query"
            class="sl-input"
            :placeholder="t('overview.autopilot.formQueryPlaceholder')"
            data-test="autopilot-form-query"
          />
        </label>
        <label class="sl-inline" style="gap: 8px">
          <input
            v-model="startForm.requestGate"
            type="checkbox"
            data-test="autopilot-form-request-gate"
          />
          <span>{{ t("overview.autopilot.requestGate") }}</span>
        </label>
        <p v-if="startError" class="sl-form-error" role="alert" data-test="autopilot-form-error">
          {{ startError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="startVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="starting"
          data-test="autopilot-form-submit"
          @click="submitStart"
        >
          {{ starting ? t("overview.autopilot.starting") : t("overview.autopilot.startSubmit") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDrawer
      v-model="detailVisible"
      :title="t('overview.autopilot.detailTitle')"
      size="640px"
      data-test="autopilot-detail-drawer"
    >
      <div v-if="activeRun" class="sl-stack">
        <p v-if="detailError" class="sl-form-error" role="alert">{{ detailError }}</p>
        <div class="sl-inline" style="flex-wrap: wrap">
          <StatusBadge :label="statusLabel(activeRun.status)" :tone="statusTone(activeRun.status)" />
          <span class="sl-field__hint">{{ activeRun.run_id }}</span>
        </div>

        <section class="sl-stack" data-test="autopilot-detail-info">
          <h3 class="sl-card__title">{{ t("overview.autopilot.runInfoTitle") }}</h3>
          <span>
            {{ t("overview.autopilot.suggestionId") }}:
            <code data-test="autopilot-detail-suggestion">{{ activeRun.suggestion_id ?? "—" }}</code>
          </span>
          <span>
            {{ t("overview.autopilot.rulesetVersion") }}:
            <code>{{ activeRun.ruleset_version ?? "—" }}</code>
          </span>
          <span>
            {{ t("overview.autopilot.gateRunId") }}:
            <code>{{ activeRun.gate_run_id ?? "—" }}</code>
          </span>
          <span>{{ t("overview.autopilot.createdBy") }}: {{ activeRun.created_by ?? "—" }}</span>
          <span>{{ t("common.createdAt") }}: {{ formatTime(activeRun.created_at) }}</span>
          <span v-if="activeRun.error" class="sl-form-error">
            {{ t("overview.autopilot.errorInfo") }}: {{ prettyJson(activeRun.error) }}
          </span>
        </section>

        <section class="sl-stack" data-test="autopilot-detail-source">
          <h3 class="sl-card__title">{{ t("overview.autopilot.sourceInfo") }}</h3>
          <span v-if="activeRun.source?.cluster_id">
            {{ t("overview.autopilot.sourceCluster") }}: {{ activeRun.source.cluster_id }}
          </span>
          <span v-if="activeRun.source?.query">
            {{ t("overview.autopilot.sourceQuery") }}: {{ activeRun.source.query }}
          </span>
          <pre class="sl-textarea" style="overflow: auto">{{ prettyJson(activeRun.source) }}</pre>
        </section>

        <section class="sl-stack" data-test="autopilot-steps">
          <h3 class="sl-card__title">{{ t("overview.autopilot.stepsTitle") }}</h3>
          <p v-if="!activeRun.steps || activeRun.steps.length === 0" class="sl-card__description">
            {{ t("overview.autopilot.noSteps") }}
          </p>
          <div v-else class="sl-stack">
            <div
              v-for="step in activeRun.steps"
              :key="step.name"
              class="sl-card sl-stack"
              style="gap: 6px"
              :data-test="`autopilot-step-${step.name}`"
            >
              <div class="sl-inline" style="flex-wrap: wrap">
                <strong>{{ step.name }}</strong>
                <StatusBadge :label="stepStatusLabel(step.status)" :tone="stepStatusTone(step.status)" />
                <span class="sl-field__hint">
                  {{ t("overview.autopilot.stepAttempts") }}: {{ step.attempts }}
                </span>
              </div>
              <span class="sl-field__hint">
                {{ t("overview.autopilot.stepStartedAt") }}: {{ formatTime(step.started_at) }} ·
                {{ t("overview.autopilot.stepFinishedAt") }}: {{ formatTime(step.finished_at) }}
              </span>
              <span v-if="step.output_ref" class="sl-field__hint">
                {{ t("overview.autopilot.outputRef") }}: {{ step.output_ref }}
              </span>
              <span v-if="step.error_code || step.error_message" class="sl-form-error">
                {{ t("overview.autopilot.stepError") }}: {{ step.error_code }} {{ step.error_message }}
              </span>
            </div>
          </div>
        </section>

        <section v-if="activeRun.preview_snapshot" class="sl-stack" data-test="autopilot-preview">
          <h3 class="sl-card__title">{{ t("overview.autopilot.previewSnapshotTitle") }}</h3>
          <pre class="sl-textarea" style="overflow: auto">{{ prettyJson(activeRun.preview_snapshot) }}</pre>
        </section>
      </div>
    </ElDrawer>
  </div>
</template>
