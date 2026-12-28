<script setup lang="ts">
import { ElMessage, ElSelect, ElOption, ElInput, ElButton } from "element-plus";;;;
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute } from "vue-router";
import { casesApi } from "../api/client";
import {
  fetchWorkbenchDiagnosis,
  fetchWorkbenchOptions,
  type WorkbenchDiagnosis,
  type WorkbenchDiagnosisParams,
  type WorkbenchOptions,
  type WorkbenchSelectionInfo,
  type WorkbenchSideSelectionParams,
} from "../api/ux/workbench";
import AiCapabilityNotice from "../components/AiCapabilityNotice.vue";
import SerpDiffPanel from "../components/rules/SerpDiffPanel.vue";
import QueryUnderstandingTraceBar from "../components/rules/QueryUnderstandingTraceBar.vue";
import WorkbenchAiSection from "../components/workbench/WorkbenchAiSection.vue";
import { useProjectStore } from "../stores/project";
import PageHeader from "../ui-kit/PageHeader.vue";
import StatusBadge from "../ui-kit/StatusBadge.vue";
import { formatTime } from "../utils/format";
import { serpQueriesFromWorkbench } from "../utils/serpDiff";
import { buildWorkbenchRuleDetails } from "../utils/workbenchRules";

const { t, te } = useI18n();
const route = useRoute();
const projectStore = useProjectStore();
const diagnosisAiEnabled = computed(() => projectStore.isAiCapabilityEnabled("diagnosis"));
const masterAiDisabled = computed(() => !projectStore.activeProjectAiCapabilities.enabled);

const query = ref(typeof route.query.query === "string" ? route.query.query : "");
watch(
  () => route.query.query,
  (next) => {
    if (typeof next === "string" && next !== query.value) {
      query.value = next;
    }
  },
);
const env = ref<"primary" | "staging">("primary");
const baselinePipelineSelection = ref("");
const baselineRulesetSelection = ref("");
const baselineOverlaySelection = ref("");
const candidatePipelineSelection = ref("");
const candidateRulesetSelection = ref("");
const candidateOverlaySelection = ref("");
const running = ref(false);
const errorText = ref("");
const diagnosis = ref<WorkbenchDiagnosis | null>(null);
const diagnosisRunId = ref(0);
const lastDiagnosisParams = ref<WorkbenchDiagnosisParams>({
  query: "",
  env: "primary",
});
const archiving = ref(false);
const options = ref<WorkbenchOptions | null>(null);
const optionsLoading = ref(false);
const rulesDrawerOpen = ref(false);
const selectedRuleId = ref<string | null>(null);

const onlinePipelineLabel = computed(() => {
  const online = options.value?.online?.pipeline;
  if (online) {
    return t("ux.workbench.selector.onlinePipelineOption", {
      name: online.profile_name || online.profile_slug,
      version: online.version,
    });
  }
  return t("ux.workbench.selector.onlineOption");
});

const onlineRulesetLabel = computed(() => {
  const online = options.value?.online?.ruleset;
  if (online) {
    return t("ux.workbench.selector.onlineRulesetOption", {
      name: online.ruleset_name || online.ruleset_slug,
      version: online.version ?? "—",
    });
  }
  return t("ux.workbench.selector.onlineOption");
});

function statusLabel(status: string | null | undefined): string {
  if (!status) return "";
  const key = `ux.workbench.statuses.${status}`;
  return te(key) ? t(key) : status;
}

const pipelineOptions = computed(() => {
  const list: Array<{ value: string; label: string }> = [
    { value: "", label: onlinePipelineLabel.value },
  ];
  for (const profile of options.value?.pipelines ?? []) {
    const name = profile.profile_name || profile.profile_slug;
    list.push({
      value: `pipeline:${profile.profile_id}:draft`,
      label: t("ux.workbench.selector.pipelineDraftOption", {
        name,
        version: profile.draft_version,
      }),
    });
    if (profile.active_version) {
      list.push({
        value: `pipeline:${profile.profile_id}:active`,
        label: t("ux.workbench.selector.pipelineActiveOption", {
          name,
          version: profile.active_version,
        }),
      });
    }
    for (const version of profile.versions ?? []) {
      list.push({
        value: `version:${version.version}`,
        label: t("ux.workbench.selector.pipelineVersionOption", {
          name,
          version: version.version,
          status: statusLabel(version.status),
        }),
      });
    }
  }
  return list;
});

const rulesetOptions = computed(() => {
  const list: Array<{ value: string; label: string }> = [
    { value: "", label: onlineRulesetLabel.value },
    { value: "bare", label: t("ux.workbench.selector.bareEngineOption") },
  ];
  for (const ruleset of options.value?.rulesets ?? []) {
    const name = ruleset.ruleset_name || ruleset.ruleset_slug;
    list.push({
      value: `ruleset:${ruleset.ruleset_id}:draft`,
      label: t("ux.workbench.selector.rulesetDraftOption", { name }),
    });
    if (ruleset.active_ruleset_version) {
      list.push({
        value: `ruleset:${ruleset.ruleset_id}:active`,
        label: t("ux.workbench.selector.rulesetActiveOption", {
          name,
          version: ruleset.active_ruleset_version,
        }),
      });
    }
    for (const version of ruleset.versions ?? []) {
      list.push({
        value: `release:${ruleset.ruleset_id}:${version.version}`,
        label: t("ux.workbench.selector.rulesetVersionOption", {
          name,
          version: version.version,
          status: statusLabel(version.status),
        }),
      });
    }
  }
  return list;
});

const overlayOptions = computed(() => {
  const list: Array<{ value: string; label: string }> = [
    { value: "", label: t("ux.rules.workbench.overlayNone") },
  ];
  for (const ruleset of options.value?.rulesets ?? []) {
    if ((ruleset.kind ?? "overlay") !== "overlay") continue;
    if ((ruleset.lifecycle_status ?? "active") !== "active") continue;
    const name = ruleset.ruleset_name || ruleset.ruleset_slug;
    list.push({
      value: `ruleset:${ruleset.ruleset_id}:draft`,
      label: t("ux.workbench.selector.rulesetDraftOption", { name }),
    });
    for (const version of ruleset.versions ?? []) {
      list.push({
        value: `release:${ruleset.ruleset_id}:${version.version}`,
        label: t("ux.workbench.selector.rulesetVersionOption", {
          name,
          version: version.version,
          status: statusLabel(version.status),
        }),
      });
    }
  }
  return list;
});

function buildSideParams(
  pipelineValue: string,
  rulesetValue: string,
  overlayValue = "",
): WorkbenchSideSelectionParams {
  const params: WorkbenchSideSelectionParams = {};
  if (pipelineValue.startsWith("pipeline:")) {
    const [, profileId, mode] = pipelineValue.split(":");
    if (profileId) {
      params.pipeline_profile_id = profileId;
      params.pipeline_mode = mode === "active" ? "active" : "draft";
    }
  } else if (pipelineValue.startsWith("version:")) {
    params.pipeline_version = pipelineValue.slice("version:".length);
  }
  if (rulesetValue === "bare") {
    params.bare = true;
  } else if (rulesetValue.startsWith("ruleset:")) {
    const [, rulesetId, mode] = rulesetValue.split(":");
    if (rulesetId) {
      params.ruleset_id = rulesetId;
      params.ruleset_mode = mode === "active" ? "active" : "draft";
    }
  } else if (rulesetValue.startsWith("release:")) {
    const rest = rulesetValue.slice("release:".length);
    const separator = rest.indexOf(":");
    if (separator > 0) {
      params.ruleset_id = rest.slice(0, separator);
      params.ruleset_version = rest.slice(separator + 1);
    }
  }
  if (rulesetValue !== "bare" && overlayValue) {
    if (overlayValue.startsWith("ruleset:")) {
      const [, rulesetId, mode] = overlayValue.split(":");
      if (rulesetId) {
        params.overlay_ruleset_id = rulesetId;
        params.overlay_ruleset_mode = mode === "active" ? "active" : "draft";
      }
    } else if (overlayValue.startsWith("release:")) {
      const rest = overlayValue.slice("release:".length);
      const separator = rest.indexOf(":");
      if (separator > 0) {
        params.overlay_ruleset_id = rest.slice(0, separator);
        params.overlay_ruleset_version = rest.slice(separator + 1);
      }
    }
  }
  return params;
}

const sandboxLink = computed(() => ({
  path: "/rules/sandbox",
  query: { query: diagnosis.value?.query ?? query.value },
}));
const autopilotLink = computed(() => {
  const q = (diagnosis.value?.query ?? query.value).trim();
  return {
    path: "/overview/autopilot",
    query: q ? { query: q, action: "start" } : {},
  };
});

const serpQueries = computed(() =>
  diagnosis.value
    ? serpQueriesFromWorkbench(diagnosis.value.engine, diagnosis.value.query)
    : [],
);

const ruleDetailsView = computed(() =>
  diagnosis.value
    ? buildWorkbenchRuleDetails(diagnosis.value.engine, t, te)
    : { details: [], chipRules: [] },
);

const movementLabels = computed(() => ({
  up: t("ux.workbench.serp.movements.up"),
  down: t("ux.workbench.serp.movements.down"),
  new: t("ux.workbench.serp.movements.new"),
  blocked: t("ux.workbench.serp.movements.blocked"),
  same: t("ux.workbench.serp.movements.same"),
}));

const baselineSelection = computed<WorkbenchSelectionInfo | null>(() => {
  const current = diagnosis.value;
  if (!current) return null;
  return (
    current.comparison?.baseline.selection ??
    current.engine.baseline_selection ??
    null
  );
});

const candidateSelection = computed<WorkbenchSelectionInfo | null>(() => {
  const current = diagnosis.value;
  if (!current) return null;
  return (
    current.comparison?.candidate.selection ??
    current.engine.candidate_selection ??
    current.engine.selection ??
    current.selection ??
    null
  );
});

function formatSelectionCombo(selection: WorkbenchSelectionInfo | null, fallbackIsBare = false): string {
  if (!selection) {
    return fallbackIsBare
      ? t("ux.workbench.selector.bareEngineOption")
      : t("ux.workbench.serp.beforeLabel");
  }
  const pipelinePart = `${selection.pipeline.profile_slug}@${selection.pipeline.version}`;
  const ruleset = selection.ruleset;
  const rulesetPart =
    ruleset && ruleset.version
      ? `${ruleset.ruleset_slug ?? "ruleset"}@${ruleset.version}`
      : t("ux.workbench.selector.bareEngineOption");
  const overlayPart =
    selection.overlay_ruleset && selection.overlay_ruleset.version
      ? ` + Overlay ${selection.overlay_ruleset.ruleset_name || selection.overlay_ruleset.version}`
      : "";
  return `${pipelinePart} + ${rulesetPart}${overlayPart}`;
}

const versionAColumnLabel = computed(() =>
  t("ux.workbench.selector.versionAColumn", {
    combo: formatSelectionCombo(baselineSelection.value, true),
  }),
);

const versionBColumnLabel = computed(() =>
  t("ux.workbench.selector.versionBColumn", {
    combo: formatSelectionCombo(candidateSelection.value, false),
  }),
);

function selectRuleFromSummary(ruleId: string) {
  selectedRuleId.value = selectedRuleId.value === ruleId ? null : ruleId;
}

async function loadOptions() {
  optionsLoading.value = true;
  try {
    const response = await fetchWorkbenchOptions(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    );
    if (response && Array.isArray(response.pipelines) && Array.isArray(response.rulesets)) {
      options.value = response;
    } else {
      options.value = null;
    }
  } catch {
    options.value = null;
  } finally {
    optionsLoading.value = false;
  }
}

async function runDiagnosis() {
  errorText.value = "";
  if (!query.value.trim()) {
    errorText.value = t("workbench.queryRequired");
    return;
  }
  const baseline = buildSideParams(
    baselinePipelineSelection.value,
    baselineRulesetSelection.value,
    baselineOverlaySelection.value,
  );
  const candidate = buildSideParams(
    candidatePipelineSelection.value,
    candidateRulesetSelection.value,
    candidateOverlaySelection.value,
  );
  const params: WorkbenchDiagnosisParams = {
    query: query.value.trim(),
    env: env.value,
    ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
    baseline,
    candidate,
  };
  running.value = true;
  selectedRuleId.value = null;
  try {
    diagnosis.value = await fetchWorkbenchDiagnosis(params);
    lastDiagnosisParams.value = params;
    diagnosisRunId.value += 1;
  } catch (error) {
    errorText.value =
      error instanceof Error && error.message
        ? `${t("workbench.runFailed")} (${error.message})`
        : t("workbench.runFailed");
  } finally {
    running.value = false;
  }
}

function onVersionSelectionChange() {
  if (query.value.trim()) void runDiagnosis();
}

async function archiveAsBadcase() {
  const current = diagnosis.value;
  if (!current) return;
  archiving.value = true;
  try {
    await casesApi.ingestBadcases({
      project_id: current.project_id,
      items: [
        {
          query: current.query,
          source: "manual",
          signal_type: "low_relevance",
          snapshot_items: current.engine.after_items,
        },
      ],
    });
    ElMessage.success(t("workbench.archiveSucceeded"));
  } catch {
    ElMessage.error(t("workbench.archiveFailed"));
  } finally {
    archiving.value = false;
  }
}

watch(
  () => projectStore.activeProjectId,
  () => {
    baselinePipelineSelection.value = "";
    baselineRulesetSelection.value = "";
    baselineOverlaySelection.value = "";
    candidatePipelineSelection.value = "";
    candidateRulesetSelection.value = "";
    candidateOverlaySelection.value = "";
    void loadOptions();
  },
);

onMounted(() => {
  if (!projectStore.loaded) void projectStore.load();
  void loadOptions();
});
</script>

<template>
  <div class="sl-stack workbench-page" data-test="workbench-page">
    <PageHeader
      :eyebrow="t('nav.top.governance')"
      :title="t('workbench.title')"
      :subtitle="t('workbench.subtitle')"
    />
    <AiCapabilityNotice
      v-if="!diagnosisAiEnabled"
      capability="diagnosis"
      :master-disabled="masterAiDisabled"
    />

    <section class="sl-card sl-stack">
      <div class="workbench-query-row">
        <label class="sl-field workbench-field--query">
          <span class="sl-field__label">{{ t("workbench.queryLabel") }}</span>
          <ElInput v-model="query" :placeholder="t('workbench.queryPlaceholder')" data-test="workbench-query" @keyup.enter="runDiagnosis" />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("workbench.envLabel") }}</span>
          <ElSelect
            v-model="env"
            data-test="workbench-env"
            :placeholder="t('workbench.envLabel')"
          >
            <ElOption value="primary" :label="t('workbench.envPrimary')" />
            <ElOption value="staging" :label="t('workbench.envStaging')" />
          </ElSelect>
        </label>
        <ElButton
          type="primary"
          class="workbench-run-btn"
          :disabled="running"
          data-test="workbench-run"
          @click="runDiagnosis"
        >
          {{ running ? t("workbench.running") : t("workbench.runAction") }}
        </ElButton>
      </div>

      <div class="workbench-ab-grid">
        <div class="sl-surface-muted sl-stack workbench-ab-card" data-test="workbench-side-baseline">
          <span class="sl-field__label">{{ t("ux.workbench.selector.baselineTitle") }}</span>
          <div class="sl-form-grid sl-form-grid--two">
            <label class="sl-field">
              <span class="sl-field__hint">{{ t("ux.workbench.selector.pipelineLabel") }}</span>
              <ElSelect
                v-model="baselinePipelineSelection"
                :disabled="optionsLoading"
                data-test="workbench-baseline-pipeline"
                @change="onVersionSelectionChange"
                :placeholder="t('ux.workbench.selector.pipelineLabel')"
              >
                <ElOption v-for="option in pipelineOptions" :key="option.value" :value="option.value" :label="option.label" />
              </ElSelect>
            </label>
            <label class="sl-field">
              <span class="sl-field__hint">{{ t("ux.workbench.selector.rulesetLabel") }}</span>
              <ElSelect
                v-model="baselineRulesetSelection"
                :disabled="optionsLoading"
                data-test="workbench-baseline-ruleset"
                @change="onVersionSelectionChange"
                :placeholder="t('ux.workbench.selector.rulesetLabel')"
              >
                <ElOption v-for="option in rulesetOptions" :key="option.value" :value="option.value" :label="option.label" />
              </ElSelect>
            </label>
            <label v-if="baselineRulesetSelection !== 'bare'" class="sl-field">
              <span class="sl-field__hint">{{ t("ux.rules.workbench.overlayLabel") }}</span>
              <ElSelect
                v-model="baselineOverlaySelection"
                :disabled="optionsLoading"
                data-test="workbench-baseline-overlay"
                @change="onVersionSelectionChange"
                :placeholder="t('ux.rules.workbench.overlayLabel')"
              >
                <ElOption v-for="option in overlayOptions" :key="option.value" :value="option.value" :label="option.label" />
              </ElSelect>
            </label>
          </div>
        </div>

        <div class="sl-surface-muted sl-stack workbench-ab-card" data-test="workbench-side-candidate">
          <span class="sl-field__label">{{ t("ux.workbench.selector.candidateTitle") }}</span>
          <div class="sl-form-grid sl-form-grid--two">
            <label class="sl-field">
              <span class="sl-field__hint">{{ t("ux.workbench.selector.pipelineLabel") }}</span>
              <ElSelect
                v-model="candidatePipelineSelection"
                :disabled="optionsLoading"
                data-test="workbench-candidate-pipeline"
                @change="onVersionSelectionChange"
                :placeholder="t('ux.workbench.selector.pipelineLabel')"
              >
                <ElOption v-for="option in pipelineOptions" :key="option.value" :value="option.value" :label="option.label" />
              </ElSelect>
            </label>
            <label class="sl-field">
              <span class="sl-field__hint">{{ t("ux.workbench.selector.rulesetLabel") }}</span>
              <ElSelect
                v-model="candidateRulesetSelection"
                :disabled="optionsLoading"
                data-test="workbench-candidate-ruleset"
                @change="onVersionSelectionChange"
                :placeholder="t('ux.workbench.selector.rulesetLabel')"
              >
                <ElOption v-for="option in rulesetOptions" :key="option.value" :value="option.value" :label="option.label" />
              </ElSelect>
            </label>
            <label v-if="candidateRulesetSelection !== 'bare'" class="sl-field">
              <span class="sl-field__hint">{{ t("ux.rules.workbench.overlayLabel") }}</span>
              <ElSelect
                v-model="candidateOverlaySelection"
                :disabled="optionsLoading"
                data-test="workbench-candidate-overlay"
                @change="onVersionSelectionChange"
                :placeholder="t('ux.rules.workbench.overlayLabel')"
              >
                <ElOption v-for="option in overlayOptions" :key="option.value" :value="option.value" :label="option.label" />
              </ElSelect>
            </label>
          </div>
        </div>
      </div>

      <span class="sl-field__hint">{{ t("ux.workbench.selector.hint") }}</span>
      <p v-if="errorText" class="sl-form-error" role="alert" data-test="workbench-error">
        {{ errorText }}
      </p>
    </section>

    <template v-if="diagnosis">
      <section class="sl-card sl-stack" data-test="workbench-engine">
        <div class="workbench-engine-head">
          <h2 class="sl-card__title">{{ t("workbench.engineTitle") }}</h2>
          <div class="sl-inline workbench-badges">
            <StatusBadge
              v-if="diagnosis.engine.connector"
              :label="`${diagnosis.engine.connector.name} · ${diagnosis.engine.connector.type}`"
              tone="info"
            />
            <StatusBadge v-else :label="t('workbench.noConnector')" tone="warning" />
            <StatusBadge
              :label="diagnosis.engine.blocklist_blocked ? t('workbench.blocklistBlocked') : t('workbench.blocklistClear')"
              :tone="diagnosis.engine.blocklist_blocked ? 'danger' : 'success'"
            />
          </div>
        </div>

        <div v-if="diagnosis.engine.error" class="sl-surface-muted sl-stack" data-test="workbench-engine-error">
          <span class="sl-form-error">{{ diagnosis.engine.error }}</span>
        </div>

        <div class="sl-surface-muted workbench-summary-bar" data-test="workbench-summary-bar">
          <div class="workbench-summary-bar__item" data-test="workbench-effective-query">
            <span class="sl-field__hint">{{ t("workbench.effectiveQuery") }}</span>
            <strong>{{ diagnosis.engine.effective_query }}</strong>
            <div v-if="diagnosis.engine.expanded_queries.length > 0" class="sl-inline workbench-badges">
              <StatusBadge
                v-for="term in diagnosis.engine.expanded_queries"
                :key="term"
                :label="term"
                tone="accent"
              />
            </div>
          </div>
          <ElButton
            size="small"
            class="workbench-rules-toggle"
            :aria-expanded="rulesDrawerOpen"
            :title="diagnosis.engine.blocklist_version ? `${t('ux.rules.blocklist.fingerprintLabel')}: ${diagnosis.engine.blocklist_version}` : undefined"
            data-test="workbench-rules-toggle"
            @click="rulesDrawerOpen = !rulesDrawerOpen"
          >
            {{
              t("ux.workbench.selector.matchedRulesToggle", {
                count: diagnosis.engine.matched_rules.length,
              })
            }}
            <span aria-hidden="true">{{ rulesDrawerOpen ? "▴" : "▾" }}</span>
          </ElButton>
        </div>

        <div
          v-if="rulesDrawerOpen"
          class="sl-surface-muted sl-stack workbench-rules-drawer"
          data-test="workbench-rules-drawer"
        >
          <div v-if="ruleDetailsView.chipRules.length > 0" class="sl-inline workbench-badges">
            <button
              v-for="rule in ruleDetailsView.chipRules"
              :key="rule.rule_id"
              type="button"
              class="workbench-rule-btn"
              :class="{ 'is-active': selectedRuleId === rule.rule_id }"
              :data-test="`workbench-rule-select-${rule.rule_id}`"
              @click="selectRuleFromSummary(rule.rule_id)"
            >
              <span>{{ rule.label }}</span>
              <span class="sl-field__hint">{{ rule.match_mode }} · {{ rule.match_pattern }}</span>
            </button>
          </div>
          <span v-else class="sl-field__hint">{{ t("workbench.noMatchedRules") }}</span>
        </div>

        <QueryUnderstandingTraceBar
          :raw-query="diagnosis.query"
          :effective-query="diagnosis.engine.effective_query"
          :parsed-query="diagnosis.engine.parsed_query"
          :es-dsl-preview="diagnosis.engine.es_dsl_preview"
        />

        <SerpDiffPanel
          v-model:selected-rule-id="selectedRuleId"
          :queries="serpQueries"
          :title="t('workbench.diffTitle')"
          :before-label="versionAColumnLabel"
          :after-label="versionBColumnLabel"
          :rules="ruleDetailsView.chipRules"
          :rule-details="ruleDetailsView.details"
          :movement-labels="movementLabels"
          :blocklist-blocked="diagnosis.engine.blocklist_blocked"
          :blocklist-version="diagnosis.engine.blocklist_version ?? null"
        />

        <div class="sl-inline workbench-actions">
          <ElButton
            type="primary"
            :disabled="archiving"
            data-test="workbench-archive-badcase"
            @click="archiveAsBadcase"
          >
            {{ archiving ? t("workbench.archiving") : t("workbench.archiveBadcase") }}
          </ElButton>
          <ElButton tag="router-link" :to="sandboxLink" data-test="workbench-go-sandbox">
            {{ t("workbench.goSandbox") }}
          </ElButton>
          <ElButton tag="router-link" :to="autopilotLink" data-test="workbench-go-autopilot">
            {{ t("workbench.goAutopilot") }}
          </ElButton>
        </div>
      </section>

      <WorkbenchAiSection
        :key="diagnosisRunId"
        :diagnosis="diagnosis"
        :params="lastDiagnosisParams"
      />

      <div class="workbench-grid">
        <section class="sl-card sl-stack" data-test="workbench-cases">
          <h2 class="sl-card__title">{{ t("workbench.casesTitle") }}</h2>
          <template v-if="diagnosis.cases.enabled && diagnosis.cases.items.length > 0">
            <div
              v-for="item in diagnosis.cases.items"
              :key="item.id"
              class="sl-stack"
              data-test="workbench-case-item"
            >
              <div class="sl-inline workbench-case-head">
                <strong>{{ item.query }}</strong>
                <StatusBadge :label="item.status ?? 'new'" tone="warning" />
              </div>
              <span class="sl-field__hint">
                {{ item.cluster_id ? `Cluster: ${item.cluster_id}` : t("workbench.noCases") }}
                · PV {{ item.affected_pv ?? 0 }}
              </span>
            </div>
          </template>
          <span v-else class="sl-field__hint">{{ t("workbench.noCases") }}</span>
        </section>

        <section class="sl-card sl-stack" data-test="workbench-experiments">
          <h2 class="sl-card__title">{{ t("workbench.experimentsTitle") }}</h2>
          <template v-if="diagnosis.experiments.enabled && diagnosis.experiments.items.length > 0">
            <div
              v-for="item in diagnosis.experiments.items"
              :key="item.id"
              class="sl-stack"
              data-test="workbench-experiment-item"
            >
              <div class="sl-inline workbench-case-head">
                <strong>{{ item.name }}</strong>
                <StatusBadge :label="item.status" tone="success" />
              </div>
              <span class="sl-field__hint">
                {{ item.variants?.map((variant) => variant.variant_key).join(" / ") || "—" }}
              </span>
            </div>
          </template>
          <span v-else class="sl-field__hint">{{ t("workbench.noExperiments") }}</span>
        </section>

        <section class="sl-card sl-stack" data-test="workbench-eval">
          <h2 class="sl-card__title">{{ t("workbench.evalTitle") }}</h2>
          <template v-if="diagnosis.eval.enabled && diagnosis.eval.judgments.length > 0">
            <div
              v-for="judgment in diagnosis.eval.judgments"
              :key="judgment.id"
              class="sl-stack"
              data-test="workbench-eval-judgment"
            >
              <div class="sl-inline workbench-case-head">
                <strong>{{ judgment.source }} · {{ judgment.grade }}</strong>
                <span class="sl-field__hint">{{ formatTime(judgment.created_at) }}</span>
              </div>
              <span class="sl-field__hint">{{ judgment.reason ?? "—" }}</span>
            </div>
          </template>
          <span v-else class="sl-field__hint">{{ t("workbench.noEval") }}</span>
        </section>
      </div>
    </template>
  </div>
</template>

<style scoped>
.workbench-query-row {
  display: grid;
  grid-template-columns: minmax(240px, 1fr) 180px auto;
  gap: var(--space-3);
  align-items: end;
}

.workbench-field--query {
  min-width: 0;
}

.workbench-run-btn {
  height: var(--control-md);
}

.workbench-ab-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-3);
}

.workbench-ab-card {
  gap: var(--space-2);
  padding: 12px 14px;
}

.workbench-actions {
  gap: 10px;
}

.workbench-engine-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.workbench-summary-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: 10px 14px;
}

.workbench-summary-bar__item {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.workbench-rules-toggle {
  gap: 6px;
}

.workbench-rules-drawer {
  padding: 10px 14px;
}

.workbench-rule-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-full);
  background: var(--surface);
  color: var(--text);
  font-size: 12px;
  cursor: pointer;
}

.workbench-rule-btn.is-active {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-on-tint);
}

.workbench-badges {
  flex-wrap: wrap;
}

.workbench-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-4);
}

.workbench-case-head {
  justify-content: space-between;
}

@media (max-width: 1080px) {
  .workbench-ab-grid,
  .workbench-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 640px) {
  .workbench-query-row {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
