<script setup lang="ts">
import { ElMessage } from "element-plus";
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import { casesApi } from "../api/client";
import {
  fetchWorkbenchDiagnosis,
  fetchWorkbenchOptions,
  type WorkbenchDiagnosis,
  type WorkbenchDiagnosisParams,
  type WorkbenchOptions,
  type WorkbenchSelectionInfo,
} from "../api/ux/workbench";
import SerpDiffPanel from "../components/rules/SerpDiffPanel.vue";
import WorkbenchAiSection from "../components/workbench/WorkbenchAiSection.vue";
import { useProjectStore } from "../stores/project";
import MetricTile from "../ui-kit/MetricTile.vue";
import PageHeader from "../ui-kit/PageHeader.vue";
import StatusBadge from "../ui-kit/StatusBadge.vue";
import { formatTime } from "../utils/format";
import { serpQueriesFromWorkbench } from "../utils/serpDiff";
import { buildWorkbenchRuleDetails } from "../utils/workbenchRules";

const { t, te } = useI18n();
const projectStore = useProjectStore();

const query = ref("");
const env = ref<"primary" | "staging">("primary");
const pipelineSelection = ref("");
const rulesetSelection = ref("");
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

function buildSelectionParams(): Pick<
  WorkbenchDiagnosisParams,
  | "pipeline_profile_id"
  | "pipeline_version"
  | "pipeline_mode"
  | "ruleset_id"
  | "ruleset_version"
  | "ruleset_mode"
> {
  const params: Pick<
    WorkbenchDiagnosisParams,
    | "pipeline_profile_id"
    | "pipeline_version"
    | "pipeline_mode"
    | "ruleset_id"
    | "ruleset_version"
    | "ruleset_mode"
  > = {};
  const pipelineValue = pipelineSelection.value;
  if (pipelineValue.startsWith("pipeline:")) {
    const [, profileId, mode] = pipelineValue.split(":");
    if (profileId) {
      params.pipeline_profile_id = profileId;
      params.pipeline_mode = mode === "active" ? "active" : "draft";
    }
  } else if (pipelineValue.startsWith("version:")) {
    params.pipeline_version = pipelineValue.slice("version:".length);
  }
  const rulesetValue = rulesetSelection.value;
  if (rulesetValue.startsWith("ruleset:")) {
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
  return params;
}

const sandboxLink = computed(() => ({
  path: "/rules/sandbox",
  query: { query: diagnosis.value?.query ?? query.value },
}));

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

const selectionInfo = computed<WorkbenchSelectionInfo | null>(() => {
  const current = diagnosis.value;
  if (!current) return null;
  return current.engine.selection ?? current.selection ?? null;
});

const pipelineComboLabel = computed(() => {
  const pipeline = selectionInfo.value?.pipeline;
  if (!pipeline) return "—";
  const name = pipeline.profile_name || pipeline.profile_slug;
  const version = pipeline.version;
  if (pipeline.source === "default") {
    return t("ux.workbench.selector.systemDefaultValue", { version });
  }
  if (pipeline.source === "online") {
    return t("ux.workbench.selector.onlinePipelineValue", { name, version });
  }
  if (pipeline.source === "draft") {
    return t("ux.workbench.selector.pipelineDraftValue", { name, version });
  }
  if (pipeline.source === "profile_active") {
    return t("ux.workbench.selector.pipelineActiveValue", { name, version });
  }
  return t("ux.workbench.selector.pipelineVersionValue", {
    name,
    version,
    status: statusLabel(pipeline.status),
  });
});

const rulesetComboLabel = computed(() => {
  const ruleset = selectionInfo.value?.ruleset;
  if (!ruleset || !ruleset.version) {
    const fallbackVersion = diagnosis.value?.engine.ruleset_version;
    return fallbackVersion
      ? t("ux.workbench.selector.rulesetFallbackValue", { version: fallbackVersion })
      : t("ux.workbench.selector.noRulesetValue");
  }
  const name = ruleset.ruleset_name || ruleset.ruleset_slug || "—";
  if (ruleset.source === "draft") {
    return t("ux.workbench.selector.rulesetDraftValue", { name, version: ruleset.version });
  }
  if (ruleset.source === "online") {
    return t("ux.workbench.selector.onlineRulesetValue", { name, version: ruleset.version });
  }
  return t("ux.workbench.selector.rulesetVersionValue", {
    name,
    version: ruleset.version,
    status: statusLabel(ruleset.status),
  });
});

const appliedRulesetChips = computed(() => {
  const applied = selectionInfo.value?.applied_rulesets ?? [];
  return applied.map((entry) => ({
    key: `${entry.ruleset_id}:${entry.ruleset_version}`,
    label: `${entry.ruleset_slug} · ${entry.ruleset_version}`,
  }));
});

const rulesetVersionTile = computed(
  () => selectionInfo.value?.ruleset?.version ?? diagnosis.value?.engine.ruleset_version ?? "—",
);

const pipelineVersionTile = computed(() => {
  const pipeline = selectionInfo.value?.pipeline;
  if (!pipeline) return "—";
  return `${pipeline.profile_slug} · ${pipeline.version}`;
});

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
  const params: WorkbenchDiagnosisParams = {
    query: query.value.trim(),
    env: env.value,
    ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
    ...buildSelectionParams(),
  };
  running.value = true;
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
    pipelineSelection.value = "";
    rulesetSelection.value = "";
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
      :eyebrow="t('workbench.eyebrow')"
      :title="t('workbench.title')"
      :subtitle="t('workbench.subtitle')"
    />

    <section class="sl-card sl-stack">
      <div class="sl-form-grid workbench-input-grid">
        <label class="sl-field workbench-field--query">
          <span class="sl-field__label">{{ t("workbench.queryLabel") }}</span>
          <input
            v-model="query"
            class="sl-input"
            :placeholder="t('workbench.queryPlaceholder')"
            data-test="workbench-query"
            @keyup.enter="runDiagnosis"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("workbench.envLabel") }}</span>
          <select v-model="env" class="sl-select" data-test="workbench-env">
            <option value="primary">{{ t("workbench.envPrimary") }}</option>
            <option value="staging">{{ t("workbench.envStaging") }}</option>
          </select>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("ux.workbench.selector.pipelineLabel") }}</span>
          <select
            v-model="pipelineSelection"
            class="sl-select"
            :disabled="optionsLoading"
            data-test="workbench-pipeline"
            @change="onVersionSelectionChange"
          >
            <option v-for="option in pipelineOptions" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("ux.workbench.selector.rulesetLabel") }}</span>
          <select
            v-model="rulesetSelection"
            class="sl-select"
            :disabled="optionsLoading"
            data-test="workbench-ruleset"
            @change="onVersionSelectionChange"
          >
            <option v-for="option in rulesetOptions" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
        </label>
      </div>
      <div class="sl-inline workbench-actions">
        <button
          type="button"
          class="sl-button sl-button--primary"
          :disabled="running"
          data-test="workbench-run"
          @click="runDiagnosis"
        >
          {{ running ? t("workbench.running") : t("workbench.runAction") }}
        </button>
        <span class="sl-field__hint">{{ t("ux.workbench.selector.hint") }}</span>
      </div>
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

        <div class="sl-surface-muted sl-stack" data-test="workbench-version-combo">
          <span class="sl-field__label">{{ t("ux.workbench.selector.comboTitle") }}</span>
          <div class="workbench-combo">
            <div class="workbench-combo__item">
              <span class="sl-field__hint">{{ t("ux.workbench.selector.pipelineLabel") }}</span>
              <strong data-test="workbench-combo-pipeline">{{ pipelineComboLabel }}</strong>
            </div>
            <div class="workbench-combo__item">
              <span class="sl-field__hint">{{ t("ux.workbench.selector.rulesetLabel") }}</span>
              <strong data-test="workbench-combo-ruleset">{{ rulesetComboLabel }}</strong>
            </div>
          </div>
          <div
            v-if="appliedRulesetChips.length > 0"
            class="sl-inline workbench-badges"
            data-test="workbench-combo-applied-rulesets"
          >
            <span class="sl-field__hint">{{ t("ux.workbench.selector.appliedRulesets") }}</span>
            <StatusBadge
              v-for="entry in appliedRulesetChips"
              :key="entry.key"
              :label="entry.label"
              tone="accent"
            />
          </div>
        </div>

        <div v-if="diagnosis.engine.error" class="sl-surface-muted sl-stack" data-test="workbench-engine-error">
          <span class="sl-form-error">{{ diagnosis.engine.error }}</span>
        </div>

        <div class="sl-grid">
          <MetricTile
            :label="t('ux.workbench.selector.pipelineTile')"
            :value="pipelineVersionTile"
          />
          <MetricTile
            :label="t('workbench.rulesetVersion')"
            :value="rulesetVersionTile"
          />
          <MetricTile
            :label="t('workbench.blocklistVersion')"
            :value="diagnosis.engine.blocklist_version ?? '—'"
          />
          <MetricTile
            :label="t('workbench.matchedRules')"
            :value="diagnosis.engine.matched_rules.length"
          />
        </div>

        <div class="sl-stack" data-test="workbench-effective-query">
          <span class="sl-field__label">{{ t("workbench.effectiveQuery") }}</span>
          <span>{{ diagnosis.engine.effective_query }}</span>
          <div v-if="diagnosis.engine.expanded_queries.length > 0" class="sl-inline workbench-badges">
            <span class="sl-field__label">{{ t("workbench.expandedQueries") }}:</span>
            <StatusBadge
              v-for="term in diagnosis.engine.expanded_queries"
              :key="term"
              :label="term"
              tone="accent"
            />
          </div>
        </div>

        <div class="sl-stack" data-test="workbench-matched-rules">
          <span class="sl-field__label">{{ t("workbench.matchedRules") }}</span>
          <div v-if="diagnosis.engine.matched_rules.length > 0" class="sl-inline workbench-badges">
            <StatusBadge
              v-for="rule in diagnosis.engine.matched_rules"
              :key="rule.id"
              :label="`${rule.type} · ${rule.match_mode} · ${rule.match_pattern}`"
              tone="accent"
            />
          </div>
          <span v-else class="sl-field__hint">{{ t("workbench.noMatchedRules") }}</span>
        </div>

        <SerpDiffPanel
          :queries="serpQueries"
          :title="t('workbench.diffTitle')"
          :before-label="t('ux.workbench.serp.beforeLabel')"
          :after-label="t('ux.workbench.serp.afterLabel')"
          :rules="ruleDetailsView.chipRules"
          :rule-details="ruleDetailsView.details"
          :movement-labels="movementLabels"
          :blocklist-blocked="diagnosis.engine.blocklist_blocked"
          :blocklist-version="diagnosis.engine.blocklist_version ?? null"
        />

        <div class="sl-inline workbench-actions">
          <button
            type="button"
            class="sl-button sl-button--primary"
            :disabled="archiving"
            data-test="workbench-archive-badcase"
            @click="archiveAsBadcase"
          >
            {{ archiving ? t("workbench.archiving") : t("workbench.archiveBadcase") }}
          </button>
          <RouterLink
            class="sl-button sl-button--secondary"
            :to="sandboxLink"
            data-test="workbench-go-sandbox"
          >
            {{ t("workbench.goSandbox") }}
          </RouterLink>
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
.workbench-input-grid {
  grid-template-columns: minmax(220px, 1.5fr) repeat(3, minmax(160px, 1fr));
  align-items: end;
}

.workbench-field--query {
  min-width: 0;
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

.workbench-badges {
  flex-wrap: wrap;
}

.workbench-combo {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-3);
}

.workbench-combo__item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  overflow-wrap: anywhere;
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
  .workbench-input-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .workbench-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 640px) {
  .workbench-input-grid,
  .workbench-combo {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
