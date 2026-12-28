<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElDropdownItem,
  ElInput,
  ElMessage,
  ElOption,
  ElSelect,
  ElTable,
  ElTableColumn,
} from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import {
  rulesApi,
  type PipelineCatalogResponse,
  type PipelineOverviewBranch,
  type PipelineOverviewPipeline,
  type PipelineOverviewResponse,
  type PipelineOverviewStage,
  type PipelineProfile,
  type RuleBlocklistEnvelope,
  type RuleSet,
  type RuleType,
} from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import { useProjectStore } from "../../stores/project";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import RowActionsMenu from "../../ui-kit/RowActionsMenu.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";

const { t, te } = useI18n();
const router = useRouter();
const projectStore = useProjectStore();

const EMPTY_CATALOG: PipelineCatalogResponse = {
  source: "builtin",
  default_profile: "default",
  profiles: [],
  stage_kinds: [],
  hooks: [],
  rule_hook_for_type: {} as Record<RuleType, string>,
  provider_slots: [],
  config_source: "gateway_yaml",
};

const EMPTY_OVERVIEW: PipelineOverviewResponse = {
  project_id: "",
  generated_at: "",
  active_ruleset_version: null,
  layers: [],
  branches: [],
  pipelines: [],
};

const EMPTY_BLOCKLIST: RuleBlocklistEnvelope = {
  schema_version: "2.0",
  blocklist_version: "—",
  compiled_at: "",
  blocked_queries: [],
  blocked_items: [],
  blocked_categories: [],
  blocked_shops: [],
};

const catalogState = useAsyncData(() => rulesApi.getPipelineCatalog(), EMPTY_CATALOG);
const rulesetsState = useAsyncData(
  () =>
    rulesApi.listRulesets(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  [] as RuleSet[],
);
const profilesState = useAsyncData(
  () =>
    rulesApi.listPipelineProfiles(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  [] as PipelineProfile[],
);
const overviewState = useAsyncData(
  () =>
    rulesApi.getPipelineOverview(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  EMPTY_OVERVIEW,
);
const blocklistState = useAsyncData(
  () =>
    rulesApi.getActiveBlocklist(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  EMPTY_BLOCKLIST,
);

const overview = computed<PipelineOverviewResponse>(() => {
  const raw = overviewState.data.value as Partial<PipelineOverviewResponse> | null;
  return {
    project_id: typeof raw?.project_id === "string" ? raw.project_id : "",
    generated_at: typeof raw?.generated_at === "string" ? raw.generated_at : "",
    active_ruleset_version:
      typeof raw?.active_ruleset_version === "string" ? raw.active_ruleset_version : null,
    layers: Array.isArray(raw?.layers) ? raw.layers : [],
    branches: Array.isArray(raw?.branches) ? raw.branches : [],
    pipelines: Array.isArray(raw?.pipelines) ? raw.pipelines : [],
  };
});

const rulesets = computed(() => rulesetsState.data.value);
const profiles = computed(() => profilesState.data.value);
const activeRulesetCount = computed(
  () => rulesets.value.filter((rs) => Boolean(rs.active_ruleset_version)).length,
);
const blocklistEntryCount = computed(() => {
  const b = blocklistState.data.value;
  return (
    (b.blocked_queries?.length ?? 0) +
    (b.blocked_items?.length ?? 0) +
    (b.blocked_categories?.length ?? 0) +
    (b.blocked_shops?.length ?? 0)
  );
});

const directoryRows = computed<PipelineOverviewPipeline[]>(() => {
  if (overview.value.pipelines.length > 0) return overview.value.pipelines;
  const rows: PipelineOverviewPipeline[] = [];
  const defaultDef = catalogState.data.value?.profiles?.[0];
  const hasOverride = profiles.value.some((p) => p.slug === "default");
  if (!hasOverride && defaultDef) {
    rows.push({
      profile_id: null,
      slug: "default",
      name: t("rules.ia.systemDefaultLabel"),
      origin: "system_preset",
      is_system_preset: true,
      overrides_system_default: false,
      pipeline_version: defaultDef.pipeline_version,
      active_version: null,
      draft_version: null,
      bound_rulesets: [],
      pending_versions_count: 0,
      stages: defaultDef.stages.map((s) => ({ ...s, rules: [] })),
      skipped_hooks: [],
      referenced_branches: 0,
      referenced_share_pct: 0,
    });
  }
  for (const profile of profiles.value) {
    rows.push({
      profile_id: profile.id,
      slug: profile.slug,
      name: profile.name,
      origin: profile.active_version ? "control_plane" : "draft_only",
      is_system_preset: false,
      overrides_system_default: profile.slug === "default",
      pipeline_version: profile.active_version ?? profile.draft_version,
      active_version: profile.active_version,
      draft_version: profile.draft_version,
      bound_rulesets: (profile.ruleset_bindings ?? []).map((b) => ({
        ruleset_id: b.ruleset_id,
        ruleset_slug: b.ruleset_slug,
        ruleset_name: b.ruleset_name,
        active_ruleset_version: b.active_ruleset_version,
        priority_order: b.priority_order,
      })),
      pending_versions_count: 0,
      stages: profile.draft.stages.map((s) => ({ ...s, rules: [] })),
      skipped_hooks: [],
      referenced_branches: 0,
      referenced_share_pct: 0,
    });
  }
  return rows;
});

const defaultPipelineSummary = computed(() => {
  const found = directoryRows.value.find((p) => p.slug === "default");
  return found ?? directoryRows.value[0] ?? null;
});

const createVisible = ref(false);
const createBusy = ref(false);
const createError = ref("");
const createForm = reactive({
  name: "",
  slug: "",
  description: "",
  cloneFrom: "builtin_default",
  rulesetIds: [] as string[],
});

const stageModalVisible = ref(false);
const activeStage = ref<PipelineOverviewStage | null>(null);
const activeStageBranch = ref<PipelineOverviewBranch | null>(null);

const presetModalVisible = ref(false);

const deleteDialogVisible = ref(false);
const deleteTarget = ref<PipelineOverviewPipeline | null>(null);

const actionError = ref("");
const actionBusyId = ref("");

async function loadAll() {
  actionError.value = "";
  await Promise.all([
    catalogState.run(),
    rulesetsState.run(),
    profilesState.run(),
    overviewState.run(),
    blocklistState.run(),
  ]);
}

watch(
  () => projectStore.activeProjectId,
  () => {
    void loadAll();
  },
);

function overviewPipeline(slug: string): PipelineOverviewPipeline | null {
  return overview.value.pipelines.find((pipeline) => pipeline.slug === slug) ?? null;
}

function branchStages(branch: PipelineOverviewBranch): PipelineOverviewStage[] {
  return overviewPipeline(branch.pipeline_profile)?.stages ?? [];
}

function branchStageRules(
  stage: PipelineOverviewStage,
  branch: PipelineOverviewBranch,
): PipelineOverviewStage["rules"] {
  const versions = branch.ruleset_versions ?? (branch.ruleset_version ? [branch.ruleset_version] : []);
  if (versions.length === 0) return [];
  return stage.rules.filter((group) => versions.includes(group.ruleset_version));
}

function stageRuleCount(
  stage: PipelineOverviewStage,
  branch: PipelineOverviewBranch,
): number {
  return branchStageRules(stage, branch).reduce((sum, g) => sum + g.rules.length, 0);
}

function stageRuleTypeCounts(
  stage: PipelineOverviewStage,
  branch: PipelineOverviewBranch,
): Array<{ type: string; count: number }> {
  const counts = new Map<string, number>();
  for (const group of branchStageRules(stage, branch)) {
    for (const rule of group.rules) {
      counts.set(rule.type, (counts.get(rule.type) ?? 0) + 1);
    }
  }
  return [...counts.entries()].map(([type, count]) => ({ type, count }));
}

function pipelineStatusLabel(pipeline: PipelineOverviewPipeline): string {
  if (pipeline.origin === "draft_only") return t("rules.pipeline.flow.originDraftOnly");
  if (pipeline.overrides_system_default) return t("rules.pipeline.flow.originOverride");
  if (pipeline.origin === "system_preset") return t("rules.pipeline.flow.originSystemPreset");
  return t("rules.pipeline.flow.originControlPlane");
}

function pipelineStatusTone(pipeline: PipelineOverviewPipeline): StatusTone {
  if (pipeline.origin === "draft_only") return "warning";
  if (pipeline.origin === "system_preset") return "info";
  return "accent";
}

function branchSegmentClass(branch: PipelineOverviewBranch): string {
  if (branch.source === "default") return "is-default";
  return branch.pipeline_origin === "control_plane" ? "is-custom" : "is-experiment";
}

function variantRoleLabel(branch: PipelineOverviewBranch): string {
  return branch.is_control
    ? t("rules.pipeline.flow.controlGroup")
    : t("rules.pipeline.flow.treatmentGroup");
}

function kindLabel(kind: string): string {
  const key = `rules.pipeline.kinds.${kind}`;
  const translated = t(key);
  return translated === key ? kind : translated;
}

function kindTone(kind: string): StatusTone {
  if (kind === "recall") return "info";
  if (kind === "rank" || kind === "rerank") return "accent";
  if (kind === "ad_mix") return "warning";
  return "neutral";
}

function hookLabel(hook: string): string {
  if (!hook) return "—";
  const key = `rules.hooks.${hook}`;
  const translated = t(key);
  return translated === key ? hook : translated;
}

function ruleTypeLabel(type: string): string {
  const key = `rules.ruleTypes.${type}`;
  const translated = t(key);
  return translated === key ? type : translated;
}

function providerLabel(name: string): string {
  const key = `rules.pipeline.providers.${name}`;
  return te(key) ? t(key) : name;
}

function openCreate(presetOverride = false) {
  createError.value = "";
  createForm.slug = presetOverride ? "default" : "";
  createForm.name = presetOverride ? t("rules.ia.defaultOverrideName") : "";
  createForm.description = "";
  createForm.cloneFrom = "builtin_default";
  createForm.rulesetIds = [];
  createVisible.value = true;
}

async function submitCreate() {
  createError.value = "";
  const slug = createForm.slug.trim();
  if (!slug) {
    createError.value = t("rules.pipeline.validation.slugRequired");
    return;
  }
  const sourceStages =
    createForm.cloneFrom === "builtin_default"
      ? catalogState.data.value.profiles[0]?.stages
      : profiles.value.find((p) => p.id === createForm.cloneFrom)?.draft.stages;

  createBusy.value = true;
  try {
    const created = await rulesApi.createPipelineProfile({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      slug,
      name: createForm.name.trim() || slug,
      description: createForm.description.trim() || null,
      ...(sourceStages && sourceStages.length > 0 ? { stages: sourceStages } : {}),
      ...(createForm.rulesetIds.length > 0 ? { ruleset_ids: createForm.rulesetIds } : {}),
    });
    ElMessage.success(t("rules.ia.pipelineCreated"));
    createVisible.value = false;
    await router.push(`/rules/pipelines/${created.id}`);
  } catch (error) {
    createError.value = `${t("rules.pipeline.saveFailed")}${error instanceof Error && error.message ? `: ${error.message}` : ""}`;
  } finally {
    createBusy.value = false;
  }
}

function goPipelineDetail(profileId: string | null | undefined) {
  if (profileId) {
    void router.push(`/rules/pipelines/${profileId}`);
    return;
  }
  presetModalVisible.value = true;
}

function goRulesetDetail(rulesetId: string | null | undefined, highlightRuleId?: string) {
  if (!rulesetId) {
    void router.push("/rules/rulesets");
    return;
  }
  void router.push({
    path: `/rules/rulesets/${rulesetId}`,
    ...(highlightRuleId ? { query: { highlight_rule: highlightRuleId } } : {}),
  });
}

function goSandbox(profileId: string | null | undefined, version?: string | null) {
  void router.push({
    path: "/rules/sandbox",
    query: {
      ...(profileId ? { pipeline_profile_id: profileId, pipeline_mode: "draft" } : {}),
      ...(!profileId && version ? { pipeline_version: version } : {}),
    },
  });
}

function openStageDetail(stage: PipelineOverviewStage, branch?: PipelineOverviewBranch) {
  activeStage.value = stage;
  activeStageBranch.value = branch ?? null;
  stageModalVisible.value = true;
}

function openDeleteProfile(row: PipelineOverviewPipeline) {
  if (!row.profile_id) return;
  deleteTarget.value = row;
  deleteDialogVisible.value = true;
}

async function confirmDeleteProfile() {
  const row = deleteTarget.value;
  if (!row?.profile_id) return;
  actionError.value = "";
  actionBusyId.value = row.profile_id;
  try {
    await rulesApi.deletePipelineProfile(row.profile_id);
    deleteDialogVisible.value = false;
    deleteTarget.value = null;
    ElMessage.success(t("rules.pipeline.deleted"));
    await loadAll();
  } catch (error) {
    actionError.value = `${t("rules.pipeline.deleteFailed")}${error instanceof Error && error.message ? `: ${error.message}` : ""}`;
  } finally {
    actionBusyId.value = "";
  }
}

onMounted(loadAll);
</script>

<template>
  <div class="sl-stack" data-test="rules-pipeline-page">
    <PageHeader
      :title="t('rules.pipeline.title')"
      :subtitle="t('rules.pipeline.subtitle')"
    >
      <template #actions>
        <ElButton data-test="pipeline-go-sandbox" @click="goSandbox(null)">
          {{ t("rules.pipeline.goSandbox") }}
        </ElButton>
        <ElButton
          type="primary"
          data-test="pipeline-create-button"
          @click="openCreate(false)"
        >
          {{ t("rules.pipeline.createAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <p v-if="actionError" class="sl-form-error" role="alert" data-test="pipeline-action-error">
      {{ actionError }}
    </p>

    <!-- Global Guardrail Strip -->
    <section class="sl-card sl-stack" data-test="pipeline-guardrail-strip">
      <div class="sl-grid pipeline-guardrail-grid">
        <button
          type="button"
          class="guardrail-tile"
          data-test="guardrail-default-pipeline"
          @click="goPipelineDetail(defaultPipelineSummary?.profile_id)"
        >
          <span class="sl-field__label">{{ t("rules.pipeline.guardrailDefaultPipeline") }}</span>
          <strong class="guardrail-tile__value">
            {{ defaultPipelineSummary?.slug ?? "default" }}
          </strong>
          <span class="sl-field__hint">
            {{ defaultPipelineSummary?.pipeline_version ?? "pl-default-v1" }}
          </span>
        </button>

        <button
          type="button"
          class="guardrail-tile"
          data-test="guardrail-active-rulesets"
          @click="router.push('/rules/rulesets')"
        >
          <span class="sl-field__label">{{ t("rules.pipeline.guardrailActiveRulesets") }}</span>
          <strong class="guardrail-tile__value">{{ activeRulesetCount }}</strong>
          <span class="sl-field__hint">
            {{ overview.active_ruleset_version ?? t("rules.pipeline.noRuleset") }}
          </span>
        </button>

        <button
          type="button"
          class="guardrail-tile is-guardrail"
          data-test="guardrail-blocklist"
          @click="router.push('/rules/blocklist')"
        >
          <span class="sl-field__label">{{ t("rules.pipeline.guardrailBlocklist") }}</span>
          <strong class="guardrail-tile__value">
            {{ blocklistState.data.value.blocklist_version || "—" }}
          </strong>
          <span class="sl-field__hint">
            {{ t("rules.ia.entriesUnit", { count: blocklistEntryCount }) }} · {{ t("rules.pipeline.guardrailBlocklistNote") }}
          </span>
        </button>
      </div>
    </section>

    <ErrorState
      v-if="catalogState.error.value && overviewState.error.value"
      :title="t('common.loadingFailed')"
      :description="t('rules.pipeline.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="loadAll"
    />

    <template v-else>
      <!-- Interactive Operational Flow Board -->
      <section
        v-if="overview.layers.length > 0"
        class="sl-card sl-stack"
        data-test="pipeline-flow-overview"
      >
        <div>
          <h2 class="sl-card__title">{{ t("rules.pipeline.flow.title") }}</h2>
          <p class="sl-card__description">{{ t("rules.pipeline.flow.hint") }}</p>
        </div>

        <div
          v-for="layer in overview.layers"
          :key="layer.layer_id"
          class="sl-stack"
          :data-test="`pipeline-flow-layer-${layer.layer_id}`"
        >
          <div class="sl-inline sl-wrap">
            <strong>{{ t("rules.pipeline.flow.layerLabel", { name: layer.layer_name }) }}</strong>
            <span class="sl-field__hint">{{ t("rules.pipeline.flow.layerTraffic") }}</span>
          </div>

          <div class="pipeline-flow-bar" data-test="pipeline-flow-distribution-bar">
            <div
              v-for="branch in layer.branches"
              :key="branch.branch_id"
              class="pipeline-flow-bar__segment"
              :class="branchSegmentClass(branch)"
              :style="{ width: `${Math.max(4, branch.share_pct)}%` }"
              :data-test="`flow-segment-${branch.branch_id}`"
              :title="`${branch.share_pct}%`"
            >
              <span>{{ branch.share_pct }}%</span>
            </div>
          </div>

          <div
            v-for="branch in layer.branches"
            :key="branch.branch_id"
            class="pipeline-flow-row"
            :data-test="`pipeline-flow-branch-${branch.branch_id}`"
          >
            <div class="pipeline-flow-source">
              <div class="sl-inline sl-wrap">
                <StatusBadge
                  :label="`${branch.share_pct}%`"
                  :tone="branch.source === 'default' ? 'info' : 'accent'"
                />
                <strong>
                  {{
                    branch.source === "default"
                      ? t("rules.pipeline.flow.defaultTraffic")
                      : branch.experiment_name
                  }}
                </strong>
                <StatusBadge
                  v-if="branch.source === 'experiment'"
                  :label="variantRoleLabel(branch)"
                  :tone="branch.is_control ? 'info' : 'accent'"
                />
              </div>
              <div class="sl-field__hint">
                <button
                  v-if="branch.ruleset_id"
                  type="button"
                  class="pipeline-chip-link"
                  :data-test="`flow-ruleset-link-${branch.branch_id}`"
                  @click="goRulesetDetail(branch.ruleset_id)"
                >
                  {{ branch.ruleset_version }} ({{ branch.ruleset_rule_count }})
                </button>
                <span v-else>
                  {{ branch.ruleset_version ?? t("rules.pipeline.flow.noRuleset") }}
                </span>
              </div>
              <div v-if="branch.fallback_reason" class="sl-form-error">
                {{ branch.fallback_reason }}
              </div>
            </div>

            <div class="pipeline-flow-arrow" aria-hidden="true">→</div>

            <div class="pipeline-flow-target">
              <div class="sl-inline sl-wrap">
                <button
                  type="button"
                  class="pipeline-node-link"
                  :data-test="`flow-pipeline-link-${branch.branch_id}`"
                  @click="goPipelineDetail(branch.pipeline_profile_id)"
                >
                  <StatusBadge
                    :label="branch.pipeline_origin === 'system_preset' ? t('rules.pipeline.flow.originSystemPreset') : t('rules.pipeline.flow.originControlPlane')"
                    :tone="branch.pipeline_origin === 'system_preset' ? 'info' : 'accent'"
                  />
                  <strong>{{ branch.pipeline_profile }}</strong>
                  <code>{{ branch.pipeline_version }}</code>
                </button>
              </div>

              <div class="pipeline-flow-stages">
                <template v-for="(stage, stageIndex) in branchStages(branch)" :key="stage.stage_id">
                  <div
                    class="pipeline-flow-stage"
                    :class="{ 'is-hook': stage.kind === 'rule_hook' }"
                    role="button"
                    tabindex="0"
                    :data-test="`flow-branch-stage-${branch.branch_id}-${stage.stage_id}`"
                    @click="openStageDetail(stage, branch)"
                    @keyup.enter="openStageDetail(stage, branch)"
                  >
                    <div class="sl-inline sl-wrap">
                      <StatusBadge :label="kindLabel(stage.kind)" :tone="kindTone(stage.kind)" />
                      <strong>{{ stage.stage_id }}</strong>
                    </div>
                    <div v-if="stage.provider" class="sl-field__hint">
                      {{ providerLabel(stage.provider) }}
                    </div>
                    <div v-if="stage.hook" class="sl-field__hint">
                      {{ hookLabel(stage.hook) }}
                    </div>
                    <div v-if="stage.kind === 'rule_hook'" class="sl-stack" style="gap: 4px">
                      <span class="sl-field__hint">
                        {{ t("rules.ia.matchedRulesSummary", { count: stageRuleCount(stage, branch) }) }}
                      </span>
                      <div v-if="stageRuleTypeCounts(stage, branch).length > 0" class="sl-inline sl-wrap">
                        <StatusBadge
                          v-for="item in stageRuleTypeCounts(stage, branch)"
                          :key="item.type"
                          :label="`${ruleTypeLabel(item.type)} ${item.count}`"
                          tone="info"
                        />
                      </div>
                    </div>
                  </div>
                  <span
                    v-if="stageIndex < branchStages(branch).length - 1"
                    class="pipeline-flow-stage-arrow"
                    aria-hidden="true"
                  >
                    →
                  </span>
                </template>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- Default Pipeline Topology Fallback when no experiments are running -->
      <section
        v-else-if="defaultPipelineSummary"
        class="sl-card sl-stack"
        data-test="pipeline-default-preview"
      >
        <div class="sl-inline sl-wrap" style="justify-content: space-between">
          <div>
            <h2 class="sl-card__title">{{ t("rules.ia.defaultPipelinePreviewTitle") }}</h2>
            <p class="sl-card__description">{{ t("rules.ia.defaultPipelinePreviewHint") }}</p>
          </div>
          <ElButton size="small" @click="goPipelineDetail(defaultPipelineSummary.profile_id)">
            {{ t("rules.ia.detailAction") }}
          </ElButton>
        </div>
        <div class="pipeline-flow-stages">
          <template v-for="(stage, stageIndex) in defaultPipelineSummary.stages" :key="stage.stage_id">
            <div
              class="pipeline-flow-stage"
              :class="{ 'is-hook': stage.kind === 'rule_hook' }"
              role="button"
              tabindex="0"
              @click="openStageDetail(stage)"
              @keyup.enter="openStageDetail(stage)"
            >
              <div class="sl-inline sl-wrap">
                <StatusBadge :label="kindLabel(stage.kind)" :tone="kindTone(stage.kind)" />
                <strong>{{ stage.stage_id }}</strong>
              </div>
              <div v-if="stage.provider" class="sl-field__hint">{{ providerLabel(stage.provider) }}</div>
              <div v-if="stage.hook" class="sl-field__hint">{{ hookLabel(stage.hook) }}</div>
            </div>
            <span
              v-if="stageIndex < defaultPipelineSummary.stages.length - 1"
              class="pipeline-flow-stage-arrow"
              aria-hidden="true"
            >
              →
            </span>
          </template>
        </div>
      </section>

      <!-- Pipeline Directory Table -->
      <section class="sl-card sl-stack" data-test="pipeline-profiles">
        <div class="sl-section-head">
          <h2 class="sl-card__title">{{ t("rules.pipeline.directoryTitle") }}</h2>
        </div>

        <ElTable
          :data="directoryRows"
          row-key="slug"
          style="width: 100%"
          data-test="pipeline-directory-table"
        >
          <ElTableColumn :label="t('rules.pipeline.colPipeline')" min-width="200">
            <template #default="{ row }">
              <button
                type="button"
                class="pipeline-name-link"
                :data-test="`pipeline-row-link-${row.slug}`"
                @click="goPipelineDetail(row.profile_id)"
              >
                <strong>{{ row.name }}</strong>
                <span class="sl-field__hint">{{ row.slug }}</span>
              </button>
            </template>
          </ElTableColumn>

          <ElTableColumn :label="t('rules.pipeline.colStatus')" width="150">
            <template #default="{ row }">
              <StatusBadge
                :label="pipelineStatusLabel(row as PipelineOverviewPipeline)"
                :tone="pipelineStatusTone(row as PipelineOverviewPipeline)"
              />
            </template>
          </ElTableColumn>

          <ElTableColumn :label="t('rules.pipeline.colActiveVersion')" width="210">
            <template #default="{ row }">
              <code>{{ row.active_version ?? row.pipeline_version }}</code>
              <span v-if="row.pending_versions_count" class="sl-field__hint">
                · {{ t("rules.ia.pendingSuffix", { count: row.pending_versions_count }) }}
              </span>
            </template>
          </ElTableColumn>

          <ElTableColumn :label="t('rules.pipeline.colBoundRulesets')" min-width="200">
            <template #default="{ row }">
              <div v-if="(row.bound_rulesets ?? []).length > 0" class="sl-inline sl-wrap">
                <button
                  v-for="rs in row.bound_rulesets"
                  :key="rs.ruleset_id"
                  type="button"
                  class="pipeline-chip-link"
                  @click="goRulesetDetail(rs.ruleset_id)"
                >
                  {{ rs.ruleset_name }}
                </button>
              </div>
              <span v-else class="sl-field__hint">—</span>
            </template>
          </ElTableColumn>

          <ElTableColumn :label="t('rules.pipeline.colShare')" width="130">
            <template #default="{ row }">{{ row.referenced_share_pct }}%</template>
          </ElTableColumn>

          <ElTableColumn :label="t('rules.pipeline.colActions')" width="260">
            <template #default="{ row }">
              <div class="sl-table-actions">
                <ElButton
                  v-if="row.profile_id"
                  size="small"
                  :data-test="`pipeline-detail-${row.profile_id}`"
                  @click="goPipelineDetail(row.profile_id)"
                >
                  {{ t("rules.ia.detailAction") }}
                </ElButton>
                <ElButton
                  v-else
                  size="small"
                  type="primary"
                  data-test="pipeline-override-default"
                  @click="openCreate(true)"
                >
                  {{ t("rules.ia.overrideDefaultAction") }}
                </ElButton>
                <ElButton
                  size="small"
                  :data-test="`pipeline-sandbox-${row.slug}`"
                  @click="goSandbox(row.profile_id, row.pipeline_version)"
                >
                  {{ t("rules.ia.sandboxAction") }}
                </ElButton>
                <RowActionsMenu
                  v-if="row.profile_id"
                  :test-id="`pipeline-more-${row.profile_id}`"
                  :disabled="actionBusyId === row.profile_id"
                >
                  <ElDropdownItem
                    class="is-danger"
                    :data-test="`pipeline-delete-${row.profile_id}`"
                    @click="openDeleteProfile(row as PipelineOverviewPipeline)"
                  >
                    {{ t("rules.pipeline.deleteAction") }}
                  </ElDropdownItem>
                </RowActionsMenu>
              </div>
            </template>
          </ElTableColumn>

          <template #empty>
            <EmptyState
              :title="t('rules.pipeline.profilesEmpty')"
              :description="t('rules.pipeline.subtitle')"
            />
          </template>
        </ElTable>
      </section>
    </template>

    <!-- Create Pipeline Modal -->
    <ElDialog
      v-model="createVisible"
      :title="t('rules.pipeline.editorCreateTitle')"
      width="560px"
      :close-on-click-modal="false"
      data-test="pipeline-create-dialog"
    >
      <div class="sl-stack">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.pipeline.editorNameLabel") }}</span>
          <ElInput
            v-model="createForm.name"
            :placeholder="t('rules.pipeline.editorNamePlaceholder')"
            data-test="pipeline-create-name"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.pipeline.editorSlugLabel") }}</span>
          <ElInput
            v-model="createForm.slug"
            :placeholder="t('rules.pipeline.editorSlugPlaceholder')"
            data-test="pipeline-create-slug"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.pipeline.editorDescriptionLabel") }}</span>
          <ElInput
            v-model="createForm.description"
            type="textarea"
            :rows="2"
            data-test="pipeline-create-description"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.ia.cloneTemplateLabel") }}</span>
          <ElSelect :placeholder="t('common.ph.cloneFrom')" v-model="createForm.cloneFrom" style="width: 100%" data-test="pipeline-create-clone">
            <ElOption :label="t('rules.ia.systemDefaultOption')" value="builtin_default" />
            <ElOption
              v-for="profile in profiles"
              :key="profile.id"
              :label="`${profile.name} (${profile.slug})`"
              :value="profile.id"
            />
          </ElSelect>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.pipeline.colBoundRulesets") }}</span>
          <ElSelect
            v-model="createForm.rulesetIds"
            multiple
            filterable
            style="width: 100%"
            :placeholder="t('rules.pipeline.bindingsAddPlaceholder')"
            data-test="pipeline-create-rulesets"
          >
            <ElOption
              v-for="rs in rulesets"
              :key="rs.id"
              :label="`${rs.name} (${rs.slug})`"
              :value="rs.id"
            />
          </ElSelect>
        </label>
        <p v-if="createError" class="sl-form-error" role="alert" data-test="pipeline-create-error">
          {{ createError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="createVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="createBusy"
          data-test="pipeline-create-submit"
          @click="submitCreate"
        >
          {{ t("rules.pipeline.createAction") }}
        </ElButton>
      </template>
    </ElDialog>

    <!-- Delete Pipeline Confirmation Modal -->
    <ElDialog
      v-model="deleteDialogVisible"
      :title="t('rules.ia.pipelineDeleteTitle')"
      width="460px"
      :close-on-click-modal="false"
      data-test="pipeline-delete-dialog"
    >
      <p class="sl-card__description">
        {{
          t("rules.ia.pipelineDeleteDesc", {
            name: deleteTarget?.name ?? "",
            slug: deleteTarget?.slug ?? "",
            share: deleteTarget?.referenced_share_pct ?? 0,
          })
        }}
      </p>
      <template #footer>
        <ElButton @click="deleteDialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="danger"
          :loading="Boolean(deleteTarget?.profile_id && actionBusyId === deleteTarget.profile_id)"
          data-test="pipeline-delete-confirm"
          @click="confirmDeleteProfile"
        >
          {{ t("rules.ia.pipelineDeleteConfirm") }}
        </ElButton>
      </template>
    </ElDialog>

    <!-- Stage Detail Inspection Modal -->
    <ElDialog
      v-model="stageModalVisible"
      :title="t('rules.pipeline.stageDetailTitle', { stageId: activeStage?.stage_id ?? '' })"
      width="560px"
      data-test="pipeline-stage-dialog"
    >
      <div v-if="activeStage" class="sl-stack">
        <div class="sl-inline sl-wrap">
          <StatusBadge :label="kindLabel(activeStage.kind)" :tone="kindTone(activeStage.kind)" />
          <span v-if="activeStage.provider" class="sl-field__hint">
            Provider: {{ providerLabel(activeStage.provider) }}
          </span>
          <span v-if="activeStage.hook" class="sl-field__hint">
            Hook: {{ hookLabel(activeStage.hook) }}
          </span>
          <span v-if="activeStage.failure_policy" class="sl-field__hint">
            {{ t("rules.ia.policyLabel") }}: {{ activeStage.failure_policy }}
          </span>
          <span v-if="activeStage.timeout_ms" class="sl-field__hint">
            {{ t("rules.ia.timeoutMsLabel") }}: {{ activeStage.timeout_ms }}ms
          </span>
        </div>
        <div v-if="activeStage.tunables && Object.keys(activeStage.tunables).length > 0" class="sl-stack">
          <span class="sl-field__label">{{ t("rules.pipeline.tunablesTitle") }}</span>
          <div class="sl-inline sl-wrap">
            <code v-for="(val, key) in activeStage.tunables" :key="key">
              {{ key }} = {{ JSON.stringify(val) }}
            </code>
          </div>
        </div>
        <div v-if="activeStage.kind === 'rule_hook'" class="sl-stack">
          <span class="sl-field__label">{{ t("rules.ia.matchedRulesLabel") }}</span>
          <template v-if="activeStageBranch && branchStageRules(activeStage, activeStageBranch).length > 0">
            <div
              v-for="group in branchStageRules(activeStage, activeStageBranch)"
              :key="group.ruleset_version"
              class="sl-stack"
            >
              <button
                type="button"
                class="pipeline-chip-link"
                @click="stageModalVisible = false; goRulesetDetail(group.ruleset_id ?? activeStageBranch.ruleset_id)"
              >
                {{ group.ruleset_name ?? group.ruleset_version }}
              </button>
              <button
                v-for="rule in group.rules"
                :key="rule.rule_id"
                type="button"
                class="pipeline-flow-rule"
                @click="stageModalVisible = false; goRulesetDetail(group.ruleset_id ?? activeStageBranch.ruleset_id, rule.rule_id)"
              >
                <StatusBadge :label="ruleTypeLabel(rule.type)" tone="info" />
                <span>{{ rule.match_mode }} {{ rule.match_pattern || "*" }}</span>
              </button>
            </div>
          </template>
          <p v-else class="sl-field__hint">{{ t("rules.pipeline.noMatchedRules") }}</p>
        </div>
      </div>
      <template #footer>
        <ElButton @click="stageModalVisible = false">{{ t("rules.ia.closeAction") }}</ElButton>
      </template>
    </ElDialog>

    <!-- System Default Inspect Modal -->
    <ElDialog
      v-model="presetModalVisible"
      :title="t('rules.pipeline.systemPresetTitle')"
      width="560px"
      data-test="pipeline-preset-dialog"
    >
      <div class="sl-stack">
        <p class="sl-card__description">{{ t("rules.pipeline.systemPresetHint") }}</p>
        <div
          v-for="(stage, idx) in catalogState.data.value.profiles[0]?.stages ?? []"
          :key="stage.stage_id"
          class="sl-inline sl-wrap"
        >
          <StatusBadge :label="String(idx + 1)" tone="info" />
          <strong>{{ stage.stage_id }}</strong>
          <StatusBadge :label="kindLabel(stage.kind)" :tone="kindTone(stage.kind)" />
          <span v-if="stage.provider" class="sl-field__hint">{{ providerLabel(stage.provider) }}</span>
          <span v-if="stage.hook" class="sl-field__hint">{{ hookLabel(stage.hook) }}</span>
        </div>
      </div>
      <template #footer>
        <ElButton @click="presetModalVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          data-test="preset-create-override-button"
          @click="presetModalVisible = false; openCreate(true)"
        >
          {{ t("rules.pipeline.createOverrideAction") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.pipeline-guardrail-grid {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.sl-wrap {
  flex-wrap: wrap;
  gap: 8px;
}

.guardrail-tile {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: var(--space-3);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface-raised);
  text-align: left;
  cursor: pointer;
}

.guardrail-tile:hover {
  border-color: var(--accent-line);
}

.guardrail-tile.is-guardrail {
  border-color: var(--warning-line, var(--line));
}

.guardrail-tile__value {
  font-family: var(--font-mono);
  font-size: 18px;
  color: var(--text);
}

.pipeline-flow-bar {
  display: flex;
  width: 100%;
  min-height: 32px;
  border-radius: var(--radius-full);
  overflow: hidden;
  border: 1px solid var(--line);
  background: var(--surface-inset);
}

.pipeline-flow-bar__segment {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4px 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--on-grade);
  white-space: nowrap;
  overflow: hidden;
  border-right: 1px solid var(--surface);
}

.pipeline-flow-bar__segment:last-child {
  border-right: none;
}

.pipeline-flow-bar__segment.is-experiment {
  background: var(--viz-blue);
}

.pipeline-flow-bar__segment.is-custom {
  background: var(--viz-green);
}

.pipeline-flow-bar__segment.is-default {
  background: var(--viz-amber);
}

.pipeline-flow-row {
  display: grid;
  grid-template-columns: minmax(170px, 0.68fr) auto minmax(0, 2.7fr);
  gap: var(--space-3);
  align-items: center;
  padding: var(--space-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface);
}

.pipeline-flow-source,
.pipeline-flow-target {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.pipeline-flow-arrow {
  font-size: 18px;
  color: var(--text-faint);
}

.pipeline-flow-stages {
  display: flex;
  align-items: stretch;
  gap: 6px;
  overflow-x: auto;
  padding-bottom: 2px;
}

.pipeline-flow-stage {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1 1 0;
  min-width: 112px;
  max-width: 220px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface-raised);
  cursor: pointer;
  transition: border-color var(--motion), background var(--motion);
}

.pipeline-flow-stage:hover {
  border-color: var(--accent);
}

.pipeline-flow-stage.is-hook {
  border-color: var(--accent-line);
  background: var(--accent-soft);
}

.pipeline-flow-stage-arrow {
  align-self: center;
  color: var(--text-faint);
}

.pipeline-flow-rule,
.pipeline-node-link,
.pipeline-chip-link,
.pipeline-name-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: none;
  background: transparent;
  padding: 0;
  color: inherit;
  cursor: pointer;
  text-align: left;
}

.pipeline-name-link {
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
}

.pipeline-chip-link {
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 12px;
}

.pipeline-chip-link:hover,
.pipeline-node-link:hover strong,
.pipeline-name-link:hover strong {
  text-decoration: underline;
}

@media (max-width: 960px) {
  .pipeline-guardrail-grid {
    grid-template-columns: 1fr;
  }

  .pipeline-flow-row {
    grid-template-columns: 1fr;
  }

  .pipeline-flow-arrow {
    transform: rotate(90deg);
    align-self: start;
  }
}
</style>
