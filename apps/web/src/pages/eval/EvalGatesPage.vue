<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElDrawer,
  ElMessage,
  ElTable,
  ElTableColumn,
  ElTag,
} from "element-plus";
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";
import {
  evalApi,
  type EvalGateRun,
  type EvalProject,
  type EvalRound,
} from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import MetricTile from "../../ui-kit/MetricTile.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { formatTime, prettyJson } from "../../utils/format";

const { t } = useI18n();
const route = useRoute();

const projectsState = useAsyncData(() => evalApi.listProjects(), [] as EvalProject[]);
const gatesState = useAsyncData(() => evalApi.listGates(), [] as EvalGateRun[]);
const projectFilter = ref(
  typeof route.query.project_id === "string" ? route.query.project_id : "",
);

const dialogVisible = ref(false);
const saving = ref(false);
const formError = ref("");
const baselineRounds = ref<EvalRound[]>([]);
const form = reactive({
  projectId: "",
  mode: "fast_llm" as "fast_llm" | "hybrid_async",
  baselineRoundId: "",
  rulesetId: "",
  rulesetVersion: "",
  queriesText: "",
});

const drawerVisible = ref(false);
const activeGate = ref<EvalGateRun | null>(null);
const detailError = ref("");
let pollTimer: ReturnType<typeof setInterval> | null = null;

const projectNames = computed(() => {
  const map = new Map<string, string>();
  for (const project of projectsState.data.value) map.set(project.id, project.name);
  return map;
});

const filteredGates = computed(() => {
  if (!projectFilter.value) return gatesState.data.value;
  return gatesState.data.value.filter((gate) => gate.project_id === projectFilter.value);
});

const activeGateId = computed(() => activeGate.value?.gate_run_id ?? activeGate.value?.id ?? "");
const activeGatePolling = computed(() => {
  const status = activeGate.value?.status ?? "";
  return ["rating", "pending", "queued", "running"].includes(status);
});

watch(
  () => route.query.project_id,
  (value) => {
    projectFilter.value = typeof value === "string" ? value : "";
  },
);

watch(drawerVisible, (open) => {
  if (!open) stopPolling();
});

function projectName(projectId: string): string {
  return projectNames.value.get(projectId) ?? projectId;
}

function verdictLabel(verdict: string | null | undefined): string {
  if (verdict === "pass") return t("eval.gates.verdictPass");
  if (verdict === "fail") return t("eval.gates.verdictFail");
  if (verdict === "inconclusive") return t("eval.gates.verdictInconclusive");
  return t("eval.gates.verdictPending");
}

function verdictTone(verdict: string | null | undefined): StatusTone {
  if (verdict === "pass") return "success";
  if (verdict === "fail") return "danger";
  if (verdict === "inconclusive") return "warning";
  return "neutral";
}

function statusLabel(status: unknown): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `eval.gates.status.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function statusTone(status: unknown): StatusTone {
  if (status === "completed") return "success";
  if (status === "failed") return "danger";
  if (status === "running") return "accent";
  if (status === "queued") return "info";
  if (status === "rating" || status === "pending") return "warning";
  return "neutral";
}

function modeLabel(mode: unknown): string {
  if (typeof mode !== "string" || !mode) return "—";
  const key = `eval.gates.mode.${mode}`;
  const translated = t(key);
  return translated === key ? mode : translated;
}

function sourceSummary(sourceRef: Record<string, unknown> | null | undefined): string {
  if (!sourceRef || Object.keys(sourceRef).length === 0) return "—";
  const parts: string[] = [];
  if (typeof sourceRef.system === "string") parts.push(sourceRef.system);
  if (typeof sourceRef.ruleset_id === "string") parts.push(sourceRef.ruleset_id);
  if (typeof sourceRef.ruleset_version === "string") parts.push(`@${sourceRef.ruleset_version}`);
  return parts.length > 0 ? parts.join(" · ") : prettyJson(sourceRef);
}

function metricsSummary(metrics: EvalGateRun["metrics"]): string {
  if (!metrics) return "—";
  const parts: string[] = [];
  if (typeof metrics.candidate_ndcg === "number") {
    parts.push(`NDCG ${metrics.candidate_ndcg.toFixed(3)}`);
  }
  if (typeof metrics.baseline_ndcg === "number") {
    parts.push(`vs ${metrics.baseline_ndcg.toFixed(3)}`);
  }
  if (typeof metrics.ndcg_delta === "number") {
    parts.push(`Δ ${metrics.ndcg_delta.toFixed(3)}`);
  }
  if (typeof metrics.regressed_query_count === "number") {
    parts.push(`regressed=${metrics.regressed_query_count}`);
  }
  return parts.length > 0 ? parts.join(" ") : "—";
}

async function loadAll() {
  await Promise.all([projectsState.run(), gatesState.run()]);
}

function openCreate() {
  form.projectId = projectFilter.value || projectsState.data.value[0]?.id || "";
  form.mode = "fast_llm";
  form.baselineRoundId = "";
  form.rulesetId = "";
  form.rulesetVersion = "";
  form.queriesText = "";
  formError.value = "";
  baselineRounds.value = [];
  dialogVisible.value = true;
  if (form.projectId) void loadProjectRounds(form.projectId);
}

async function loadProjectRounds(projectId: string) {
  if (!projectId) {
    baselineRounds.value = [];
    return;
  }
  try {
    baselineRounds.value = await evalApi.listProjectRounds(projectId);
  } catch {
    baselineRounds.value = [];
  }
}

function onProjectChange() {
  form.baselineRoundId = "";
  void loadProjectRounds(form.projectId);
}

interface ParsedGateQuery {
  query: string;
  role: "target" | "guardrail";
  baseline_items: unknown[];
  candidate_items: unknown[];
}

function parseGateQueries(raw: string): ParsedGateQuery[] {
  const text = raw.trim();
  if (!text) return [];
  if (text.startsWith("[") || text.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return [];
    }
    const rows = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === "object" &&
          Array.isArray((parsed as { queries?: unknown }).queries)
        ? (parsed as { queries: unknown[] }).queries
        : [];
    const result: ParsedGateQuery[] = [];
    for (const row of rows) {
      if (typeof row === "string" && row.trim() !== "") {
        result.push({
          query: row.trim(),
          role: "target",
          baseline_items: [],
          candidate_items: [],
        });
        continue;
      }
      if (!row || typeof row !== "object") continue;
      const record = row as Record<string, unknown>;
      if (typeof record.query !== "string" || record.query.trim() === "") continue;
      result.push({
        query: record.query.trim(),
        role: record.role === "guardrail" ? "guardrail" : "target",
        baseline_items: Array.isArray(record.baseline_items) ? record.baseline_items : [],
        candidate_items: Array.isArray(record.candidate_items) ? record.candidate_items : [],
      });
    }
    return result;
  }
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((query) => ({
      query,
      role: "target" as const,
      baseline_items: [],
      candidate_items: [],
    }));
}

async function submitGate() {
  formError.value = "";
  if (!form.projectId) {
    formError.value = t("eval.gates.projectRequired");
    return;
  }
  if (!form.rulesetId.trim()) {
    formError.value = t("eval.gates.rulesetRequired");
    return;
  }
  if (!form.rulesetVersion.trim()) {
    formError.value = t("eval.gates.versionRequired");
    return;
  }
  const queries = parseGateQueries(form.queriesText);
  if (queries.length === 0) {
    formError.value = t("eval.gates.queriesRequired");
    return;
  }
  saving.value = true;
  try {
    const body: Record<string, unknown> = {
      project_id: form.projectId,
      idempotency_key: `web-gate-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      mode: form.mode,
      ruleset_id: form.rulesetId.trim(),
      ruleset_version: form.rulesetVersion.trim(),
      source_ref: {
        system: "verqua-web",
        ruleset_id: form.rulesetId.trim(),
        ruleset_version: form.rulesetVersion.trim(),
      },
      queries,
    };
    if (form.baselineRoundId) body.baseline_round_id = form.baselineRoundId;
    await evalApi.createGate(form.projectId, body);
    dialogVisible.value = false;
    ElMessage.success(t("eval.gates.createSucceeded"));
    await gatesState.run();
  } catch {
    formError.value = t("eval.gates.createFailed");
  } finally {
    saving.value = false;
  }
}

function stopPolling() {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startPollingIfNeeded() {
  stopPolling();
  if (!drawerVisible.value || !activeGatePolling.value) return;
  pollTimer = setInterval(() => {
    if (activeGateId.value) void loadGateDetail(activeGateId.value);
  }, 3000);
}

async function loadGateDetail(gateRunId: string) {
  try {
    const gate = await evalApi.getGate(gateRunId);
    activeGate.value = gate;
    detailError.value = "";
    startPollingIfNeeded();
  } catch {
    detailError.value = t("eval.gates.detailLoadFailed");
  }
}

async function openGateDetail(row: unknown) {
  const gate = row as EvalGateRun;
  drawerVisible.value = true;
  activeGate.value = gate;
  detailError.value = "";
  await loadGateDetail(gate.gate_run_id ?? gate.id);
}

onMounted(loadAll);
onBeforeUnmount(stopPolling);
</script>

<template>
  <div class="sl-stack" data-test="eval-gates-page">
    <PageHeader
      :eyebrow="t('eval.gates.eyebrow')"
      :title="t('eval.gates.title')"
      :subtitle="t('eval.gates.subtitle')"
    >
      <template #actions>
        <ElButton type="primary" data-test="gate-create" @click="openCreate">
          {{ t("eval.gates.createAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <section class="sl-card sl-inline" style="flex-wrap: wrap">
      <label class="sl-field">
        <span class="sl-field__label">{{ t("eval.gates.filterProject") }}</span>
        <select v-model="projectFilter" class="sl-select" data-test="gates-project-filter">
          <option value="">{{ t("eval.gates.allProjects") }}</option>
          <option v-for="project in projectsState.data.value" :key="project.id" :value="project.id">
            {{ project.name }}
          </option>
        </select>
      </label>
    </section>

    <ErrorState
      v-if="gatesState.error.value"
      :title="t('common.loadingFailed')"
      :description="t('eval.gates.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="loadAll"
    />
    <ElTable
      v-else
      :data="filteredGates"
      v-loading="gatesState.loading.value"
      :empty-text="t('common.empty')"
      data-test="eval-gates-table"
      style="width: 100%"
    >
      <ElTableColumn :label="t('eval.gates.colId')" min-width="150">
        <template #default="{ row }">
          <span style="font-family: var(--font-mono)">{{ row.gate_run_id ?? row.id }}</span>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colProject')" min-width="140">
        <template #default="{ row }">{{ projectName(row.project_id) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colMode')" width="120">
        <template #default="{ row }">{{ row.mode ? modeLabel(row.mode) : "—" }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colVerdict')" width="110">
        <template #default="{ row }">
          <StatusBadge :label="verdictLabel(row.verdict)" :tone="verdictTone(row.verdict)" />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colStatus')" width="110">
        <template #default="{ row }">
          <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colSource')" min-width="190">
        <template #default="{ row }">{{ sourceSummary(row.source_ref) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colMetrics')" min-width="190">
        <template #default="{ row }">{{ metricsSummary(row.metrics) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colCreatedAt')" width="170">
        <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colActions')" width="120">
        <template #default="{ row }">
          <ElButton
            size="small"
            :data-test="`gate-detail-${row.gate_run_id ?? row.id}`"
            @click="openGateDetail(row)"
          >
            {{ t("eval.gates.viewDetail") }}
          </ElButton>
        </template>
      </ElTableColumn>
      <template #empty>
        <EmptyState :title="t('eval.gates.empty')" :description="t('eval.gates.emptyHint')" />
      </template>
    </ElTable>

    <ElDialog
      v-model="dialogVisible"
      :title="t('eval.gates.form.title')"
      width="640px"
      :close-on-click-modal="false"
    >
      <div class="sl-stack">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("eval.gates.form.project") }}</span>
          <select
            v-model="form.projectId"
            class="sl-select"
            data-test="gate-form-project"
            @change="onProjectChange"
          >
            <option value="">{{ t("eval.gates.form.projectPlaceholder") }}</option>
            <option v-for="project in projectsState.data.value" :key="project.id" :value="project.id">
              {{ project.name }}
            </option>
          </select>
        </label>
        <div class="sl-form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("eval.gates.form.mode") }}</span>
            <select v-model="form.mode" class="sl-select" data-test="gate-form-mode">
              <option value="fast_llm">{{ modeLabel("fast_llm") }}</option>
              <option value="hybrid_async">{{ modeLabel("hybrid_async") }}</option>
            </select>
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("eval.gates.form.baseline") }}</span>
            <select v-model="form.baselineRoundId" class="sl-select" data-test="gate-form-baseline">
              <option value="">{{ t("eval.gates.form.baselineNone") }}</option>
              <option v-for="round in baselineRounds" :key="round.id" :value="round.id">
                {{ round.name }}
              </option>
            </select>
          </label>
        </div>
        <div class="sl-form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("eval.gates.form.rulesetId") }}</span>
            <input
              v-model="form.rulesetId"
              class="sl-input"
              :placeholder="t('eval.gates.form.rulesetIdPlaceholder')"
              data-test="gate-form-ruleset-id"
            />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("eval.gates.form.rulesetVersion") }}</span>
            <input
              v-model="form.rulesetVersion"
              class="sl-input"
              :placeholder="t('eval.gates.form.rulesetVersionPlaceholder')"
              data-test="gate-form-ruleset-version"
            />
          </label>
        </div>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("eval.gates.form.queries") }}</span>
          <textarea
            v-model="form.queriesText"
            class="sl-textarea"
            :placeholder="t('eval.gates.form.queriesPlaceholder')"
            data-test="gate-form-queries"
          />
        </label>
        <p v-if="formError" class="sl-form-error" role="alert" data-test="gate-form-error">
          {{ formError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="dialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="saving"
          data-test="gate-form-submit"
          @click="submitGate"
        >
          {{ saving ? t("common.saving") : t("common.submit") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDrawer
      v-model="drawerVisible"
      :title="t('eval.gates.detailTitle')"
      size="620px"
    >
      <div v-if="detailError" class="sl-form-error" role="alert">{{ detailError }}</div>
      <div v-if="activeGate" class="sl-stack" data-test="gate-detail-drawer">
        <header class="sl-inline" style="justify-content: space-between">
          <strong style="font-family: var(--font-mono)">{{ activeGate.gate_run_id }}</strong>
          <div class="sl-inline">
            <StatusBadge :label="verdictLabel(activeGate.verdict)" :tone="verdictTone(activeGate.verdict)" />
            <StatusBadge :label="statusLabel(activeGate.status)" :tone="statusTone(activeGate.status)" />
          </div>
        </header>

        <div v-if="activeGatePolling" class="sl-banner sl-banner--info">
          {{ t("eval.gates.pollingHint") }}
        </div>

        <section class="sl-card sl-stack">
          <h3 class="sl-card__title">{{ t("eval.gates.metricsTitle") }}</h3>
          <div class="sl-grid" style="grid-template-columns: repeat(3, minmax(0, 1fr))">
            <MetricTile
              :label="t('eval.gates.metricsBaseline')"
              :value="
                activeGate.metrics && typeof activeGate.metrics.baseline_ndcg === 'number'
                  ? activeGate.metrics.baseline_ndcg.toFixed(3)
                  : '—'
              "
              tone="info"
              data-test="gate-metric-baseline"
            />
            <MetricTile
              :label="t('eval.gates.metricsCandidate')"
              :value="
                activeGate.metrics && typeof activeGate.metrics.candidate_ndcg === 'number'
                  ? activeGate.metrics.candidate_ndcg.toFixed(3)
                  : '—'
              "
              tone="accent"
              data-test="gate-metric-candidate"
            />
            <MetricTile
              :label="t('eval.gates.metricsDelta')"
              :value="
                activeGate.metrics && typeof activeGate.metrics.ndcg_delta === 'number'
                  ? activeGate.metrics.ndcg_delta.toFixed(3)
                  : '—'
              "
              tone="success"
              data-test="gate-metric-delta"
            />
          </div>
          <pre v-if="activeGate.metrics" class="sl-textarea" style="overflow: auto">{{ prettyJson(activeGate.metrics) }}</pre>
        </section>

        <section class="sl-card sl-stack">
          <h3 class="sl-card__title">{{ t("eval.gates.failedChecksTitle") }}</h3>
          <div v-if="activeGate.failed_checks.length > 0" class="sl-inline" style="flex-wrap: wrap">
            <ElTag
              v-for="check in activeGate.failed_checks"
              :key="String(check)"
              type="danger"
              effect="plain"
            >
              {{ check }}
            </ElTag>
          </div>
          <span v-else>{{ t("eval.gates.noFailedChecks") }}</span>
        </section>

        <section class="sl-card sl-stack">
          <h3 class="sl-card__title">{{ t("eval.gates.regressedQueriesTitle") }}</h3>
          <ElTable
            :data="activeGate.regressed_queries"
            :empty-text="t('eval.gates.noRegressedQueries')"
            size="small"
            style="width: 100%"
          >
            <ElTableColumn :label="t('eval.gates.regressedColQuery')" prop="query" min-width="130" />
            <ElTableColumn :label="t('eval.gates.regressedColRole')" prop="role" width="90" />
            <ElTableColumn :label="t('eval.gates.regressedColBase')" prop="base_score" width="90" />
            <ElTableColumn :label="t('eval.gates.regressedColTarget')" prop="target_score" width="90" />
            <ElTableColumn :label="t('eval.gates.regressedColDelta')" prop="delta" width="90" />
          </ElTable>
        </section>

        <section class="sl-card sl-stack">
          <h3 class="sl-card__title">{{ t("eval.gates.sourceRefTitle") }}</h3>
          <pre class="sl-textarea" style="overflow: auto">{{ prettyJson(activeGate.source_ref) }}</pre>
        </section>
      </div>
      <template #footer>
        <ElButton @click="drawerVisible = false">{{ t("common.close") }}</ElButton>
      </template>
    </ElDrawer>
  </div>
</template>
