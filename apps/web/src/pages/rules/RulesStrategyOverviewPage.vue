<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElTable,
  ElTableColumn,
} from "element-plus";
import { computed, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import {
  rulesApi,
  type PipelineOverviewBranch,
  type PipelineOverviewHookBreakdown,
  type PipelineOverviewResponse,
  type PipelineStageDefinition,
  type PipelineStageKind,
} from "../../api/client";
import PipelineSwimlane, { type HookRuleCountSummary } from "../../components/rules/PipelineSwimlane.vue";
import { useAsyncData } from "../../composables/useAsyncData";
import { useProjectStore } from "../../stores/project";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";

const { t } = useI18n();
const router = useRouter();
const projectStore = useProjectStore();

const EMPTY_OVERVIEW: PipelineOverviewResponse = {
  project_id: "",
  generated_at: "",
  active_ruleset_version: null,
  layers: [],
  branches: [],
  pipelines: [],
};

const overviewState = useAsyncData(
  () =>
    rulesApi.getPipelineOverview(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  EMPTY_OVERVIEW,
);

watch(
  () => projectStore.activeProjectId,
  () => {
    void overviewState.run();
  },
);

const overview = computed(() => overviewState.data.value);
const defaultPipeline = computed(() => overview.value.default_pipeline ?? null);
const defaultPipelineStages = computed<PipelineStageDefinition[]>(() =>
  (defaultPipeline.value?.stages ?? []).map((stage) => ({
    stage_id: stage.stage_id,
    kind: stage.kind as PipelineStageKind,
    ...(stage.provider ? { provider: stage.provider } : {}),
    ...(stage.hook ? { hook: stage.hook } : {}),
    ...(stage.parallel_group ? { parallel_group: stage.parallel_group } : {}),
    ...(stage.failure_policy === "required" || stage.failure_policy === "fail_open"
      ? { failure_policy: stage.failure_policy }
      : {}),
    ...(stage.timeout_ms !== undefined ? { timeout_ms: stage.timeout_ms } : {}),
    ...(stage.max_candidates !== undefined ? { max_candidates: stage.max_candidates } : {}),
  })),
);
const baselineHookCounts = computed<Record<string, HookRuleCountSummary>>(() => {
  const baselineBranch = (overview.value.branches ?? []).find((b) => b.source === "default");
  const out: Record<string, HookRuleCountSummary> = {};
  for (const row of baselineBranch?.stage_rule_counts ?? []) {
    out[row.hook] = {
      main: row.main_count ?? 0,
      overlay: row.overlay_count ?? 0,
      total: row.total_count ?? 0,
    };
  }
  return out;
});
const mainRuleset = computed(() => overview.value.main_ruleset ?? null);
const blocklistSummary = computed(
  () =>
    overview.value.blocklist_summary ?? {
      total_entries: 0,
      org_entries: 0,
      project_entries: 0,
      updated_at: null,
    },
);

const experimentLayers = computed(() =>
  (overview.value.layers ?? []).map((layer) => ({
    ...layer,
    experimentBranches: (layer.branches ?? []).filter((branch) => branch.source === "experiment"),
  })),
);

const hasRunningExperiments = computed(() =>
  experimentLayers.value.some((layer) => layer.experimentBranches.length > 0),
);

const hookDialogVisible = ref(false);
const hookDialogTitle = ref("");
const hookDialogRows = ref<PipelineOverviewHookBreakdown[]>([]);
const hookDialogSkipped = ref<string[]>([]);

function openBaselineHooks() {
  const baselineBranch = (overview.value.branches ?? []).find((b) => b.source === "default");
  hookDialogTitle.value = t("ux.rules.overview.baselineRowLabel");
  hookDialogRows.value = baselineBranch?.stage_rule_counts ?? [];
  hookDialogSkipped.value = (defaultPipeline.value?.skipped_hooks ?? []).map((s) => s.hook);
  hookDialogVisible.value = true;
}

function openBranchHooks(branch: PipelineOverviewBranch) {
  hookDialogTitle.value = branch.experiment_name
    ? `${branch.experiment_name} / ${branch.variant_name ?? branch.variant_key ?? ""}`
    : t("ux.rules.overview.baselineRowLabel");
  hookDialogRows.value = branch.stage_rule_counts ?? [];
  const pl = (overview.value.pipelines ?? []).find((p) => p.slug === branch.pipeline_profile);
  hookDialogSkipped.value = (pl?.skipped_hooks ?? []).map((s) => s.hook);
  hookDialogVisible.value = true;
}

function strategyLabel(branch: PipelineOverviewBranch): string {
  const mainVer = branch.main_ruleset_version ?? mainRuleset.value?.active_version ?? null;
  const ovVer = branch.overlay_ruleset_version ?? null;
  if (mainVer && ovVer) {
    return `${mainVer} + ${branch.overlay_ruleset_name || ovVer}`;
  }
  if (ovVer) return branch.overlay_ruleset_name || ovVer;
  return mainVer ?? t("ux.rules.overview.noActiveMain");
}

function hookLabel(hook: string): string {
  const map: Record<string, string> = {
    pre_recall: "pre_recall",
    post_recall: "post_recall",
    score_adjust: "score_adjust",
    finalize: "finalize",
  };
  return map[hook] ?? hook;
}

onMounted(overviewState.run);
</script>

<template>
  <div class="sl-stack" data-test="rules-overview-page">
    <PageHeader
      :eyebrow="t('nav.top.governance')"
      :title="t('ux.rules.overview.title')"
      :subtitle="t('ux.rules.overview.subtitle')"
    >
      <template #actions>
        <ElButton data-test="overview-open-rulesets" @click="router.push('/rules/rulesets')">
          {{ t("nav.sidebar.rules.rulesets") }}
        </ElButton>
        <ElButton type="primary" data-test="overview-open-sandbox" @click="router.push('/rules/sandbox')">
          {{ t("nav.sidebar.rules.sandbox") }}
        </ElButton>
      </template>
    </PageHeader>

    <ErrorState
      v-if="overviewState.error.value"
      :title="t('common.loadingFailed')"
      :description="t('common.loadingFailed')"
      :retry-label="t('common.retry')"
      @retry="overviewState.run"
    />

    <template v-else>
      <section class="sl-card sl-stack" data-test="overview-baseline-card">
        <div class="overview-card-head">
          <h2 class="sl-card__title">{{ t("ux.rules.overview.baselineTitle") }}</h2>
          <ElButton size="small" link data-test="overview-baseline-hooks" @click="openBaselineHooks">
            {{ t("ux.rules.overview.viewHookBreakdown") }}
          </ElButton>
        </div>

        <div class="sl-grid overview-baseline-grid">
          <div class="sl-surface-muted overview-baseline-cell" data-test="overview-default-pipeline">
            <span class="sl-field__hint">{{ t("ux.rules.overview.defaultPipeline") }}</span>
            <div class="overview-baseline-value">
              <strong>{{ defaultPipeline?.name ?? "default" }}</strong>
              <StatusBadge
                v-if="defaultPipeline?.is_system_preset"
                :label="t('ux.rules.overview.systemPreset')"
                tone="neutral"
              />
            </div>
            <span class="sl-mono sl-field__hint">{{ defaultPipeline?.version ?? "pl-default-v1" }}</span>
          </div>

          <div class="sl-surface-muted overview-baseline-cell" data-test="overview-main-ruleset">
            <span class="sl-field__hint">{{ t("ux.rules.overview.mainRuleset") }}</span>
            <div class="overview-baseline-value">
              <strong>{{ mainRuleset?.active_version ?? t("ux.rules.overview.noActiveMain") }}</strong>
            </div>
            <ElButton
              v-if="mainRuleset?.ruleset_id"
              link
              size="small"
              class="overview-cell-link"
              @click="router.push(`/rules/rulesets/${mainRuleset.ruleset_id}`)"
            >
              {{ t("ux.rules.overview.activeRuleCount", { count: mainRuleset?.rule_count ?? 0 }) }}
            </ElButton>
          </div>

          <button
            type="button"
            class="sl-surface-muted overview-baseline-cell overview-baseline-cell--clickable"
            data-test="overview-blocklist-summary"
            @click="router.push('/rules/blocklist')"
          >
            <span class="sl-field__hint">{{ t("ux.rules.overview.blocklistGuardrail") }}</span>
            <div class="overview-baseline-value">
              <strong>{{ t("ux.rules.overview.blocklistEntries", { count: blocklistSummary.total_entries }) }}</strong>
              <StatusBadge :label="t('ux.rules.overview.blocklistInstantHint')" tone="success" />
            </div>
            <span class="sl-field__hint">
              {{
                t("ux.rules.overview.blocklistBreakdown", {
                  org: blocklistSummary.org_entries,
                  project: blocklistSummary.project_entries,
                })
              }}
            </span>
          </button>
        </div>
        <div v-if="defaultPipelineStages.length > 0" class="sl-stack">
          <div class="overview-card-head">
            <span class="sl-field__hint">{{ t("ux.rules.overview.defaultPipeline") }}</span>
            <ElButton
              v-if="defaultPipeline?.profile_id"
              link
              size="small"
              data-test="overview-edit-default-pipeline"
              @click="router.push(`/rules/pipelines/${defaultPipeline.profile_id}`)"
            >
              {{ t("ux.rules.swimlane.openPipelineDetail") }} →
            </ElButton>
          </div>
          <PipelineSwimlane
            :stages="defaultPipelineStages"
            :hook-rule-counts="baselineHookCounts"
            mode="readonly"
            compact
            @drilldown-hook="openBaselineHooks"
          />
        </div>
      </section>

      <section class="sl-card sl-stack" data-test="overview-experiments-card">
        <div class="overview-card-head">
          <h2 class="sl-card__title">{{ t("ux.rules.overview.experimentsTitle") }}</h2>
        </div>

        <EmptyState
          v-if="!hasRunningExperiments"
          :title="t('ux.rules.overview.experimentsEmpty')"
          description=""
        />

        <div v-else class="sl-stack">
          <div
            v-for="layer in experimentLayers"
            :key="layer.layer_id"
            class="sl-stack"
          >
            <template v-if="layer.experimentBranches.length > 0">
              <div class="sl-field__hint">{{ layer.layer_name }}</div>
              <ElTable
                :data="layer.experimentBranches"
                row-key="branch_id"
                style="width: 100%"
                data-test="overview-experiments-table"
              >
                <ElTableColumn :label="t('ux.rules.overview.colBranch')" min-width="220">
                  <template #default="{ row }">
                    <div class="overview-branch-name">
                      <ElButton
                        v-if="row.experiment_id"
                        link
                        @click="router.push(`/experiments/${row.experiment_id}`)"
                      >
                        {{ row.experiment_name }}
                      </ElButton>
                      <span v-else>{{ row.experiment_name ?? "—" }}</span>
                      <span class="sl-field__hint">
                        {{ row.variant_name || row.variant_key }}
                      </span>
                    </div>
                  </template>
                </ElTableColumn>
                <ElTableColumn :label="t('ux.rules.overview.colShare')" width="110">
                  <template #default="{ row }">{{ row.share_pct }}%</template>
                </ElTableColumn>
                <ElTableColumn :label="t('ux.rules.overview.colStrategy')" min-width="240">
                  <template #default="{ row }">
                    <span class="sl-mono">{{ strategyLabel(row as PipelineOverviewBranch) }}</span>
                  </template>
                </ElTableColumn>
                <ElTableColumn :label="t('ux.rules.overview.colPipeline')" min-width="210">
                  <template #default="{ row }">
                    <StatusBadge
                      v-if="row.reuses_default_pipeline !== false"
                      :label="t('ux.rules.overview.reuseDefaultPipeline')"
                      tone="neutral"
                    />
                    <StatusBadge
                      v-else
                      :label="
                        t('ux.rules.overview.pipelineDiff', {
                          slug: row.pipeline_profile,
                          version: row.pipeline_version,
                        })
                      "
                      tone="warning"
                    />
                  </template>
                </ElTableColumn>
                <ElTableColumn :label="t('ux.rules.overview.colActions')" width="120" fixed="right">
                  <template #default="{ row }">
                    <ElButton
                      size="small"
                      link
                      :data-test="`overview-branch-hooks-${row.branch_id}`"
                      @click="openBranchHooks(row as PipelineOverviewBranch)"
                    >
                      {{ t("ux.rules.overview.viewHookBreakdown") }}
                    </ElButton>
                  </template>
                </ElTableColumn>
              </ElTable>
            </template>
          </div>
        </div>
      </section>
    </template>

    <ElDialog
      v-model="hookDialogVisible"
      :title="t('ux.rules.overview.hookDialogTitle')"
      width="560px"
      align-center
      data-test="overview-hook-dialog"
    >
      <div class="sl-stack">
        <p class="sl-field__hint">{{ hookDialogTitle }} · {{ t("ux.rules.overview.hookDialogSubtitle") }}</p>
        <p v-if="hookDialogSkipped.length > 0" class="sl-form-error">
          {{ t("ux.rules.overview.skippedHooksWarning", { hooks: hookDialogSkipped.join(", ") }) }}
        </p>
        <ElTable :data="hookDialogRows" row-key="hook" style="width: 100%">
          <ElTableColumn :label="t('ux.rules.overview.colHook')" prop="hook" min-width="140">
            <template #default="{ row }">
              <span class="sl-mono">{{ hookLabel(row.hook) }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.rules.overview.colMainCount')" prop="main_count" width="110" />
          <ElTableColumn :label="t('ux.rules.overview.colOverlayCount')" prop="overlay_count" width="120" />
          <ElTableColumn :label="t('ux.rules.overview.colTotalCount')" prop="total_count" width="90" />
        </ElTable>
      </div>
    </ElDialog>
  </div>
</template>

<style scoped>
.overview-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.overview-baseline-grid {
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
}

.overview-baseline-cell {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 16px;
  border-radius: var(--radius-md);
  text-align: left;
  border: 0;
}

.overview-baseline-cell--clickable {
  cursor: pointer;
}

.overview-baseline-value {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.overview-cell-link {
  align-self: flex-start;
  padding-left: 0;
}

.overview-branch-name {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
}
</style>
