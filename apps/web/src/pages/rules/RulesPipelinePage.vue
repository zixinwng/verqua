<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  rulesApi,
  type PipelineCatalogResponse,
  type PipelineDefinition,
  type PipelineOverviewBranch,
  type PipelineOverviewPipeline,
  type PipelineOverviewResponse,
  type PipelineOverviewStage,
  type PipelineProfile,
  type PipelineStageDefinition,
  type PipelineStageKind,
  type PipelineTunableSpec,
  type PipelineVersion,
  type RuleItem,
  type RuleSet,
  type RuleType,
} from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import { useProjectStore } from "../../stores/project";
import AppButton from "../../ui-kit/AppButton.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";

const { t, te } = useI18n();
const projectStore = useProjectStore();

const STAGE_KINDS: readonly PipelineStageKind[] = [
  "recall",
  "rank",
  "rerank",
  "ad_mix",
  "rule_hook",
];
const HOOKS = ["pre_recall", "post_recall", "score_adjust", "finalize"] as const;

const EMPTY_CATALOG: PipelineCatalogResponse = {
  source: "builtin",
  default_profile: "",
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

interface TunableDraft {
  key: string;
  type: "number" | "boolean" | "string";
  defaultValue: string;
  min: string;
  max: string;
  enumText: string;
}

interface StageDraft {
  stageId: string;
  kind: PipelineStageKind;
  provider: string;
  hook: string;
  failurePolicy: "" | "required" | "fail_open";
  timeoutMs: string;
  maxCandidates: string;
  tunables: TunableDraft[];
  configText: string;
}

interface ProfileEditor {
  id: string | null;
  slug: string;
  name: string;
  description: string;
  stages: StageDraft[];
}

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

const activeRuleset = ref<RuleSet | null>(null);
const rules = ref<RuleItem[]>([]);
const rulesLoading = ref(false);
const rulesError = ref("");
const selectedProfileId = ref("");
const versions = ref<PipelineVersion[]>([]);
const versionsLoading = ref(false);
const actionError = ref("");
const actionNotice = ref("");
const actionBusy = ref(false);

const editorVisible = ref(false);
const editor = ref<ProfileEditor | null>(null);
const editorError = ref("");
const editorNotice = ref("");
const editorBusy = ref(false);
const newStageKind = ref<PipelineStageKind>("recall");

const catalog = computed(() => catalogState.data.value);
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
const profiles = computed(() => profilesState.data.value);
const selectedProfile = computed(
  () => profiles.value.find((profile) => profile.id === selectedProfileId.value) ?? null,
);
const hookMap = computed<Record<string, string>>(
  () => catalog.value.rule_hook_for_type as Record<string, string>,
);
const activeVersion = computed(() =>
  selectedProfile.value?.active_version
    ? versions.value.find(
        (version) => version.pipeline_version === selectedProfile.value?.active_version,
      ) ?? null
    : null,
);
const displayDefinition = computed<PipelineDefinition | null>(() => {
  if (selectedProfile.value) {
    return activeVersion.value?.definition ?? selectedProfile.value.draft;
  }
  return catalog.value.profiles[0] ?? null;
});
const summaryProfile = computed(
  () => selectedProfile.value?.slug ?? catalog.value.default_profile ?? "default",
);
const summaryVersion = computed(() => {
  if (selectedProfile.value) {
    return selectedProfile.value.active_version ?? selectedProfile.value.draft_version;
  }
  return catalog.value.profiles[0]?.pipeline_version ?? "";
});

function hookForType(type: string): string {
  return hookMap.value[type] ?? (type === "filter" ? "post_recall" : "");
}

function rulesForHook(hook: string): RuleItem[] {
  return rules.value.filter((rule) => hookForType(rule.type) === hook);
}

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
  if (!branch.ruleset_version) return [];
  return stage.rules.filter((group) => group.ruleset_version === branch.ruleset_version);
}

function skippedRulesForBranch(branch: PipelineOverviewBranch) {
  if (!branch.ruleset_version) return [];
  const pipeline = overviewPipeline(branch.pipeline_profile);
  return (pipeline?.skipped_hooks ?? []).filter(
    (group) => group.ruleset_version === branch.ruleset_version,
  );
}

function variantRoleLabel(branch: PipelineOverviewBranch): string {
  return branch.is_control
    ? t("rules.pipeline.flow.controlGroup")
    : t("rules.pipeline.flow.treatmentGroup");
}

function branchRulesetSourceLabel(branch: PipelineOverviewBranch): string {
  const key = `rules.pipeline.flow.rulesetSource.${branch.ruleset_source}`;
  const translated = t(key);
  return translated === key ? branch.ruleset_source : translated;
}

function pipelineOriginLabel(branch: PipelineOverviewBranch): string {
  if (branch.pipeline_origin === "system_preset") {
    return t("rules.pipeline.flow.originSystemPreset");
  }
  return branch.pipeline_profile === "default"
    ? t("rules.pipeline.flow.originOverride")
    : t("rules.pipeline.flow.originControlPlane");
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

function ruleCountForHook(hook: string): number {
  return rulesForHook(hook).length;
}

function ruleLabel(rule: RuleItem): string {
  const pattern = rule.match?.pattern ? rule.match.pattern : "*";
  return `${ruleTypeLabel(rule.type)} · ${rule.match?.mode ?? "any"} ${pattern}`;
}

function isSuperseded(version: PipelineVersion): boolean {
  return version.status !== "active";
}

async function loadRules(ruleset: RuleSet | null) {
  activeRuleset.value = ruleset;
  rules.value = [];
  rulesError.value = "";
  if (!ruleset) return;
  rulesLoading.value = true;
  try {
    rules.value = await rulesApi.listRules(ruleset.id);
  } catch {
    rulesError.value = t("rules.pipeline.rulesLoadFailed");
  } finally {
    rulesLoading.value = false;
  }
}

async function loadVersions(profileId: string) {
  versions.value = [];
  if (!profileId) return;
  versionsLoading.value = true;
  try {
    versions.value = await rulesApi.listPipelineVersions(profileId);
  } catch {
    actionError.value = t("rules.pipeline.versionLoadFailed");
  } finally {
    versionsLoading.value = false;
  }
}

async function loadAll() {
  actionError.value = "";
  await Promise.all([
    catalogState.run(),
    rulesetsState.run(),
    profilesState.run(),
    overviewState.run(),
  ]);
  const sets = rulesetsState.data.value;
  const target = sets.find((entry) => entry.active_ruleset_version) ?? sets[0] ?? null;
  await loadRules(target);
  const list = profilesState.data.value;
  if (!list.some((profile) => profile.id === selectedProfileId.value)) {
    selectedProfileId.value = list[0]?.id ?? "";
  }
  if (selectedProfileId.value) {
    await loadVersions(selectedProfileId.value);
  } else {
    versions.value = [];
  }
}

watch(
  () => projectStore.activeProjectId,
  () => {
    void loadAll();
  },
);

async function selectProfile(profile: PipelineProfile) {
  selectedProfileId.value = profile.id;
  actionError.value = "";
  actionNotice.value = "";
  await loadVersions(profile.id);
}

function toTunableDrafts(specs?: Record<string, PipelineTunableSpec>): TunableDraft[] {
  return Object.entries(specs ?? {}).map(([key, spec]) => ({
    key,
    type: spec.type,
    defaultValue: String(spec.default),
    min: spec.min === undefined ? "" : String(spec.min),
    max: spec.max === undefined ? "" : String(spec.max),
    enumText: Array.isArray(spec.enum) ? spec.enum.join(", ") : "",
  }));
}

function toStageDraft(stage: PipelineStageDefinition): StageDraft {
  return {
    stageId: stage.stage_id,
    kind: stage.kind,
    provider: stage.provider ?? "",
    hook: stage.hook ?? (stage.kind === "rule_hook" ? "pre_recall" : ""),
    failurePolicy: stage.failure_policy ?? "",
    timeoutMs: stage.timeout_ms === undefined ? "" : String(stage.timeout_ms),
    maxCandidates: stage.max_candidates === undefined ? "" : String(stage.max_candidates),
    tunables: toTunableDrafts(stage.tunables),
    configText: stage.config ? JSON.stringify(stage.config, null, 2) : "",
  };
}

function editorFromProfile(profile: PipelineProfile): ProfileEditor {
  return {
    id: profile.id,
    slug: profile.slug,
    name: profile.name,
    description: profile.description ?? "",
    stages: profile.draft.stages.map(toStageDraft),
  };
}

function openCreate() {
  const baseStages = catalog.value.profiles[0]?.stages ?? [];
  editor.value = {
    id: null,
    slug: "",
    name: "",
    description: "",
    stages: baseStages.map(toStageDraft),
  };
  editorError.value = "";
  editorNotice.value = "";
  editorVisible.value = true;
}

function openEdit(profile: PipelineProfile) {
  selectedProfileId.value = profile.id;
  editor.value = editorFromProfile(profile);
  editorError.value = "";
  editorNotice.value = "";
  editorVisible.value = true;
  void loadVersions(profile.id);
}

function closeEditor() {
  editorVisible.value = false;
  editor.value = null;
  editorError.value = "";
  editorNotice.value = "";
}

function addStage() {
  if (!editor.value) return;
  editor.value.stages.push({
    stageId: "",
    kind: newStageKind.value,
    provider: "",
    hook: newStageKind.value === "rule_hook" ? "pre_recall" : "",
    failurePolicy: "",
    timeoutMs: "",
    maxCandidates: "",
    tunables: [],
    configText: "",
  });
}

function removeStage(index: number) {
  editor.value?.stages.splice(index, 1);
}

function moveStage(index: number, delta: number) {
  const stages = editor.value?.stages;
  if (!stages) return;
  const target = index + delta;
  if (target < 0 || target >= stages.length) return;
  const [entry] = stages.splice(index, 1);
  if (entry) stages.splice(target, 0, entry);
}

function addTunable(stage: StageDraft) {
  stage.tunables.push({
    key: "",
    type: "number",
    defaultValue: "",
    min: "",
    max: "",
    enumText: "",
  });
}

function removeTunable(stage: StageDraft, index: number) {
  stage.tunables.splice(index, 1);
}

function buildTunableSpec(draft: TunableDraft): { ok: true; key: string; spec: PipelineTunableSpec } | { ok: false } {
  const key = draft.key.trim();
  if (!key) return { ok: false };
  if (draft.type === "number") {
    if (draft.defaultValue.trim() === "") return { ok: false };
    const value = Number(draft.defaultValue);
    if (!Number.isFinite(value)) return { ok: false };
    const spec: PipelineTunableSpec = { type: "number", default: value };
    if (draft.min.trim() !== "") {
      const min = Number(draft.min);
      if (!Number.isFinite(min)) return { ok: false };
      spec.min = min;
    }
    if (draft.max.trim() !== "") {
      const max = Number(draft.max);
      if (!Number.isFinite(max)) return { ok: false };
      spec.max = max;
    }
    return { ok: true, key, spec };
  }
  if (draft.type === "boolean") {
    if (draft.defaultValue.trim() !== "true" && draft.defaultValue.trim() !== "false") {
      return { ok: false };
    }
    return {
      ok: true,
      key,
      spec: { type: "boolean", default: draft.defaultValue.trim() === "true" },
    };
  }
  const spec: PipelineTunableSpec = {
    type: "string",
    default: draft.defaultValue,
  };
  const values = draft.enumText
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (values.length > 0) spec.enum = values;
  return { ok: true, key, spec };
}

function buildStagesPayload(
  source: ProfileEditor,
): { ok: true; stages: PipelineStageDefinition[] } | { ok: false; message: string } {
  const stages: PipelineStageDefinition[] = [];
  for (let index = 0; index < source.stages.length; index += 1) {
    const draft = source.stages[index]!;
    const stageId = draft.stageId.trim();
    if (!stageId) {
      return { ok: false, message: t("rules.pipeline.validation.stageIdRequired", { index: index + 1 }) };
    }
    const stage: PipelineStageDefinition = { stage_id: stageId, kind: draft.kind };
    if (draft.kind === "rule_hook") {
      if (!draft.hook) {
        return { ok: false, message: t("rules.pipeline.validation.hookRequired", { index: index + 1 }) };
      }
      stage.hook = draft.hook;
    } else {
      const provider = draft.provider.trim();
      if (!provider) {
        return { ok: false, message: t("rules.pipeline.validation.providerRequired", { index: index + 1 }) };
      }
      stage.provider = provider;
    }
    if (draft.failurePolicy) stage.failure_policy = draft.failurePolicy;
    const timeoutRaw = String(draft.timeoutMs ?? "").trim();
    if (timeoutRaw !== "") {
      const timeout = Number(timeoutRaw);
      if (!Number.isFinite(timeout) || timeout <= 0) {
        return { ok: false, message: t("rules.pipeline.validation.timeoutInvalid", { index: index + 1 }) };
      }
      stage.timeout_ms = timeout;
    }
    const maxRaw = String(draft.maxCandidates ?? "").trim();
    if (maxRaw !== "") {
      const max = Number(maxRaw);
      if (!Number.isInteger(max) || max <= 0) {
        return { ok: false, message: t("rules.pipeline.validation.maxCandidatesInvalid", { index: index + 1 }) };
      }
      stage.max_candidates = max;
    }
    if (draft.tunables.length > 0) {
      const tunables: Record<string, PipelineTunableSpec> = {};
      for (const row of draft.tunables) {
        const built = buildTunableSpec(row);
        if (!built.ok) {
          return { ok: false, message: t("rules.pipeline.validation.tunableInvalid", { index: index + 1 }) };
        }
        tunables[built.key] = built.spec;
      }
      stage.tunables = tunables;
    }
    if (draft.configText.trim() !== "") {
      try {
        const parsed = JSON.parse(draft.configText) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return { ok: false, message: t("rules.pipeline.validation.configInvalid", { index: index + 1 }) };
        }
        stage.config = parsed as Record<string, unknown>;
      } catch {
        return { ok: false, message: t("rules.pipeline.validation.configInvalid", { index: index + 1 }) };
      }
    }
    stages.push(stage);
  }
  if (stages.length === 0) {
    return { ok: false, message: t("rules.pipeline.validation.stagesRequired") };
  }
  return { ok: true, stages };
}

async function refreshAfterMutation(profileId: string) {
  await Promise.all([profilesState.run(), overviewState.run()]);
  selectedProfileId.value = profileId;
  await loadVersions(profileId);
}

async function saveDraft() {
  const current = editor.value;
  if (!current) return;
  editorError.value = "";
  editorNotice.value = "";
  const slug = current.slug.trim();
  if (!current.id && !slug) {
    editorError.value = t("rules.pipeline.validation.slugRequired");
    return;
  }
  const built = buildStagesPayload(current);
  if (!built.ok) {
    editorError.value = built.message;
    return;
  }
  editorBusy.value = true;
  try {
    const saved = current.id
      ? await rulesApi.updatePipelineProfile(current.id, {
          name: current.name.trim() || slug,
          description: current.description.trim() || null,
          stages: built.stages,
        })
      : await rulesApi.createPipelineProfile({
          ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
          slug,
          name: current.name.trim() || slug,
          description: current.description.trim() || null,
          stages: built.stages,
        });
    editor.value = editorFromProfile(saved);
    editorNotice.value = t("rules.pipeline.editorSaved");
    await refreshAfterMutation(saved.id);
  } catch (error) {
    editorError.value = `${t("rules.pipeline.saveFailed")}${error instanceof Error && error.message ? `: ${error.message}` : ""}`;
  } finally {
    editorBusy.value = false;
  }
}

async function publishProfile(profileId: string) {
  actionError.value = "";
  actionNotice.value = "";
  actionBusy.value = true;
  try {
    const published = await rulesApi.publishPipelineProfile(profileId);
    actionNotice.value = t("rules.pipeline.published", {
      version: published.version.pipeline_version,
    });
    await refreshAfterMutation(profileId);
    if (editor.value?.id === profileId) {
      editor.value = editorFromProfile(published.profile);
      editorNotice.value = actionNotice.value;
    }
  } catch (error) {
    actionError.value = `${t("rules.pipeline.publishFailed")}${error instanceof Error && error.message ? `: ${error.message}` : ""}`;
  } finally {
    actionBusy.value = false;
  }
}

async function activateVersion(version: PipelineVersion) {
  if (!selectedProfile.value) return;
  actionError.value = "";
  actionNotice.value = "";
  actionBusy.value = true;
  try {
    const activated = await rulesApi.activatePipelineVersion(
      selectedProfile.value.id,
      version.pipeline_version,
    );
    actionNotice.value = t("rules.pipeline.activated", {
      version: activated.version.pipeline_version,
    });
    await refreshAfterMutation(selectedProfile.value.id);
  } catch (error) {
    actionError.value = `${t("rules.pipeline.activateFailed")}${error instanceof Error && error.message ? `: ${error.message}` : ""}`;
  } finally {
    actionBusy.value = false;
  }
}

async function deleteProfile(profile: PipelineProfile) {
  actionError.value = "";
  actionNotice.value = "";
  actionBusy.value = true;
  try {
    await rulesApi.deletePipelineProfile(profile.id);
    if (selectedProfileId.value === profile.id) selectedProfileId.value = "";
    if (editor.value?.id === profile.id) closeEditor();
    actionNotice.value = t("rules.pipeline.deleted");
    await profilesState.run();
    const list = profilesState.data.value;
    selectedProfileId.value = list[0]?.id ?? "";
    if (selectedProfileId.value) await loadVersions(selectedProfileId.value);
    else versions.value = [];
  } catch (error) {
    actionError.value = `${t("rules.pipeline.deleteFailed")}${error instanceof Error && error.message ? `: ${error.message}` : ""}`;
  } finally {
    actionBusy.value = false;
  }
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

function failurePolicy(stage: PipelineStageDefinition): "required" | "fail_open" {
  if (stage.failure_policy) return stage.failure_policy;
  return stage.kind === "recall" || stage.kind === "rule_hook" ? "required" : "fail_open";
}

function failureLabel(stage: PipelineStageDefinition): string {
  return failurePolicy(stage) === "required"
    ? t("rules.pipeline.failureRequired")
    : t("rules.pipeline.failureFailOpen");
}

function stageHookTypes(stage: PipelineStageDefinition): string[] {
  if (!stage.hook) return [];
  return catalog.value.hooks.find((entry) => entry.hook === stage.hook)?.rule_types ?? [];
}

function tunableEntries(stage: PipelineStageDefinition): Array<[string, string]> {
  return Object.entries(stage.tunables ?? {}).map(([key, spec]) => [key, String(spec.default)]);
}

onMounted(loadAll);
</script>

<template>
  <div class="sl-stack" data-test="rules-pipeline-page">
    <PageHeader
      :eyebrow="t('rules.pipeline.eyebrow')"
      :title="t('rules.pipeline.title')"
      :subtitle="t('rules.pipeline.subtitle')"
    >
      <template #actions>
        <AppButton
          variant="primary"
          test-id="pipeline-create-button"
          @click="openCreate"
        >
          {{ t("rules.pipeline.createAction") }}
        </AppButton>
      </template>
    </PageHeader>

    <p v-if="actionError" class="sl-form-error" role="alert" data-test="pipeline-action-error">
      {{ actionError }}
    </p>
    <p v-if="actionNotice" class="sl-banner sl-banner--success" data-test="pipeline-action-notice">
      {{ actionNotice }}
    </p>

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
        style="gap: 8px"
        :data-test="`pipeline-flow-layer-${layer.layer_id}`"
      >
        <div class="sl-inline" style="flex-wrap: wrap; gap: 8px">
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
            <div class="sl-inline" style="flex-wrap: wrap; gap: 6px">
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
            <div v-if="branch.source === 'experiment'" class="sl-field__hint">
              {{ t("rules.pipeline.flow.variantLine", {
                key: branch.variant_key ?? "—",
                name: branch.variant_name ?? "—",
                role: variantRoleLabel(branch),
              }) }}
            </div>
            <div class="sl-field__hint">
              {{ t("rules.pipeline.flow.rulesetLine", {
                version: branch.ruleset_version ?? t("rules.pipeline.flow.noRuleset"),
                count: branch.ruleset_rule_count,
                source: branchRulesetSourceLabel(branch),
              }) }}
            </div>
            <div v-if="branch.fallback_reason" class="sl-form-error">
              {{ branch.fallback_reason }}
            </div>
          </div>
          <div class="pipeline-flow-arrow" aria-hidden="true">→</div>
          <div class="pipeline-flow-target">
            <div class="sl-inline" style="flex-wrap: wrap; gap: 6px">
              <StatusBadge
                :label="pipelineOriginLabel(branch)"
                :tone="branch.pipeline_origin === 'system_preset' ? 'info' : 'accent'"
              />
              <strong>{{ branch.pipeline_profile }}</strong>
              <code>{{ branch.pipeline_version }}</code>
              <span class="sl-field__hint">{{ branch.pipeline_name }}</span>
              <span v-if="branch.requested_profile" class="sl-field__hint">
                {{ t("rules.pipeline.flow.requestedProfile", { profile: branch.requested_profile }) }}
              </span>
            </div>
            <div class="pipeline-flow-stages">
              <template v-for="(stage, stageIndex) in branchStages(branch)" :key="stage.stage_id">
                <div
                  class="pipeline-flow-stage"
                  :class="{ 'is-hook': stage.kind === 'rule_hook' }"
                  :data-test="`flow-branch-stage-${branch.branch_id}-${stage.stage_id}`"
                >
                  <div class="sl-inline" style="flex-wrap: wrap; gap: 4px">
                    <StatusBadge :label="kindLabel(stage.kind)" :tone="kindTone(stage.kind)" />
                    <strong>{{ stage.stage_id }}</strong>
                  </div>
                  <div v-if="stage.provider" class="sl-field__hint">
                    {{ t("rules.pipeline.stageProvider") }}: {{ providerLabel(stage.provider) }}
                  </div>
                  <div v-if="stage.hook" class="sl-field__hint">
                    {{ hookLabel(stage.hook) }}
                  </div>
                  <div
                    v-for="group in branchStageRules(stage, branch)"
                    :key="group.ruleset_version"
                    class="pipeline-flow-rule-group"
                  >
                    <div
                      v-for="rule in group.rules"
                      :key="rule.rule_id"
                      class="pipeline-flow-rule"
                      :data-test="`flow-rule-${branch.branch_id}-${stage.stage_id}-${rule.rule_id}`"
                    >
                      <StatusBadge :label="ruleTypeLabel(rule.type)" tone="info" />
                      <span class="sl-field__hint">
                        {{ rule.match_mode }} {{ rule.match_pattern || "*" }}
                      </span>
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
            <div
              v-if="skippedRulesForBranch(branch).length > 0"
              class="sl-field__hint"
              data-test="pipeline-flow-skipped"
            >
              <strong>{{ t("rules.pipeline.flow.skippedHooks") }}：</strong>
              <span
                v-for="group in skippedRulesForBranch(branch)"
                :key="`${group.hook}-${group.ruleset_version}`"
              >
                {{ hookLabel(group.hook) }} ·
                {{ group.rules.map((rule) => ruleTypeLabel(rule.type)).join(" / ") }}
              </span>
            </div>
          </div>
        </div>
      </div>
      <div v-if="overview.pipelines.length > 0" class="sl-stack" data-test="pipeline-status-list">
        <h3 class="sl-card__title">{{ t("rules.pipeline.flow.statusTitle") }}</h3>
        <div
          v-for="pipeline in overview.pipelines"
          :key="pipeline.slug"
          class="sl-inline"
          style="flex-wrap: wrap; gap: 8px"
          :data-test="`pipeline-status-${pipeline.slug}`"
        >
          <StatusBadge
            :label="pipelineStatusLabel(pipeline)"
            :tone="pipelineStatusTone(pipeline)"
          />
          <strong>{{ pipeline.slug }}</strong>
          <code>{{ pipeline.pipeline_version }}</code>
          <span class="sl-field__hint">{{ pipeline.name }}</span>
          <span class="sl-field__hint">
            {{ t("rules.pipeline.flow.referenced", {
              count: pipeline.referenced_branches,
              share: pipeline.referenced_share_pct,
            }) }}
          </span>
        </div>
      </div>
    </section>

    <ErrorState
      v-if="catalogState.error.value"
      :title="t('common.loadingFailed')"
      :description="t('rules.pipeline.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="loadAll"
    />
    <template v-else>
      <section class="sl-card sl-stack" data-test="pipeline-summary">
        <div class="sl-inline" style="flex-wrap: wrap; justify-content: space-between">
          <div class="sl-field">
            <span class="sl-field__label">{{ t("rules.pipeline.summaryProfile") }}</span>
            <span data-test="pipeline-summary-profile">{{ summaryProfile }}</span>
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("rules.pipeline.summaryVersion") }}</span>
            <span data-test="pipeline-summary-version">{{ summaryVersion || "—" }}</span>
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("rules.pipeline.summaryStages") }}</span>
            <span>{{ displayDefinition?.stages.length ?? 0 }}</span>
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("rules.pipeline.summaryActiveRuleset") }}</span>
            <span data-test="pipeline-summary-ruleset">
              {{ activeRuleset?.name ?? t("rules.pipeline.noRuleset") }}
            </span>
          </div>
        </div>
        <p class="sl-card__description">{{ t("rules.pipeline.sourceHint") }}</p>
      </section>

      <section class="sl-card sl-stack" data-test="pipeline-profiles">
        <h2 class="sl-card__title">{{ t("rules.pipeline.profilesTitle") }}</h2>
        <p v-if="profiles.length === 0" class="sl-card__description">
          {{ t("rules.pipeline.profilesEmpty") }}
        </p>
        <div v-else class="sl-stack">
          <div
            v-for="profile in profiles"
            :key="profile.id"
            class="sl-card sl-stack"
            style="gap: 6px"
            :data-test="`pipeline-profile-${profile.id}`"
          >
            <div class="sl-inline" style="flex-wrap: wrap">
              <StatusBadge
                :label="profile.id === selectedProfileId ? t('rules.pipeline.selected') : profile.slug"
                :tone="profile.id === selectedProfileId ? 'accent' : 'info'"
              />
              <strong>{{ profile.name }}</strong>
              <span class="sl-field__hint">{{ profile.slug }}</span>
              <span class="sl-field__hint">
                active: {{ profile.active_version ?? t("rules.pipeline.notPublished") }}
              </span>
              <span class="sl-field__hint">{{ profile.draft_version }}</span>
            </div>
            <div class="sl-inline" style="flex-wrap: wrap; gap: 6px">
              <AppButton
                variant="secondary"
                size="sm"
                :test-id="`pipeline-select-${profile.id}`"
                @click="selectProfile(profile)"
              >
                {{ t("rules.pipeline.viewAction") }}
              </AppButton>
              <AppButton
                variant="secondary"
                size="sm"
                :test-id="`pipeline-edit-${profile.id}`"
                @click="openEdit(profile)"
              >
                {{ t("rules.pipeline.editAction") }}
              </AppButton>
              <AppButton
                variant="primary"
                size="sm"
                :test-id="`pipeline-publish-${profile.id}`"
                :loading="actionBusy"
                @click="publishProfile(profile.id)"
              >
                {{ t("rules.pipeline.publishAction") }}
              </AppButton>
              <AppButton
                variant="danger"
                size="sm"
                :test-id="`pipeline-delete-${profile.id}`"
                :loading="actionBusy"
                @click="deleteProfile(profile)"
              >
                {{ t("rules.pipeline.deleteAction") }}
              </AppButton>
            </div>
          </div>
        </div>
      </section>

      <section
        v-if="editorVisible && editor"
        class="sl-card sl-stack"
        data-test="pipeline-editor"
      >
        <div class="sl-inline" style="flex-wrap: wrap; justify-content: space-between">
          <h2 class="sl-card__title">
            {{
              editor.id
                ? t("rules.pipeline.editorEditTitle", { slug: editor.slug })
                : t("rules.pipeline.editorCreateTitle")
            }}
          </h2>
          <div class="sl-inline" style="flex-wrap: wrap; gap: 6px">
            <AppButton
              variant="secondary"
              size="sm"
              test-id="pipeline-editor-close"
              @click="closeEditor"
            >
              {{ t("common.cancel") }}
            </AppButton>
            <AppButton
              variant="primary"
              size="sm"
              test-id="pipeline-save-draft"
              :loading="editorBusy"
              @click="saveDraft"
            >
              {{ t("rules.pipeline.saveDraftAction") }}
            </AppButton>
            <AppButton
              v-if="editor.id"
              variant="primary"
              size="sm"
              test-id="pipeline-editor-publish"
              :loading="actionBusy"
              @click="publishProfile(editor.id)"
            >
              {{ t("rules.pipeline.publishAction") }}
            </AppButton>
          </div>
        </div>
        <p v-if="editorError" class="sl-form-error" role="alert" data-test="pipeline-editor-error">
          {{ editorError }}
        </p>
        <p v-if="editorNotice" class="sl-banner sl-banner--success" data-test="pipeline-editor-notice">
          {{ editorNotice }}
        </p>
        <div class="sl-form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rules.pipeline.editorSlugLabel") }}</span>
            <input
              v-model="editor.slug"
              class="sl-input"
              :disabled="Boolean(editor.id)"
              :placeholder="t('rules.pipeline.editorSlugPlaceholder')"
              data-test="pipeline-editor-slug"
            />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rules.pipeline.editorNameLabel") }}</span>
            <input
              v-model="editor.name"
              class="sl-input"
              :placeholder="t('rules.pipeline.editorNamePlaceholder')"
              data-test="pipeline-editor-name"
            />
          </label>
        </div>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.pipeline.editorDescriptionLabel") }}</span>
          <textarea
            v-model="editor.description"
            class="sl-textarea"
            rows="2"
            data-test="pipeline-editor-description"
          />
        </label>

        <div class="sl-inline" style="flex-wrap: wrap; justify-content: space-between">
          <h3 class="sl-card__title">{{ t("rules.pipeline.editorStagesTitle") }}</h3>
          <div class="sl-inline" style="gap: 6px">
            <select v-model="newStageKind" class="sl-select" data-test="pipeline-add-stage-kind">
              <option v-for="kind in STAGE_KINDS" :key="kind" :value="kind">
                {{ kindLabel(kind) }}
              </option>
            </select>
            <AppButton
              variant="secondary"
              size="sm"
              test-id="pipeline-add-stage"
              @click="addStage"
            >
              {{ t("rules.pipeline.addStageAction") }}
            </AppButton>
          </div>
        </div>
        <p v-if="editor.stages.length === 0" class="sl-field__hint">
          {{ t("rules.pipeline.validation.stagesRequired") }}
        </p>
        <div
          v-for="(stage, index) in editor.stages"
          :key="index"
          class="sl-card sl-stack"
          style="gap: 8px"
          :data-test="`pipeline-editor-stage-${index}`"
        >
          <div class="sl-inline" style="flex-wrap: wrap; justify-content: space-between">
            <strong>{{ t("rules.pipeline.stageLabel", { index: index + 1 }) }}</strong>
            <div class="sl-inline" style="gap: 4px">
              <AppButton
                variant="secondary"
                size="sm"
                :test-id="`pipeline-stage-up-${index}`"
                @click="moveStage(index, -1)"
              >
                ↑
              </AppButton>
              <AppButton
                variant="secondary"
                size="sm"
                :test-id="`pipeline-stage-down-${index}`"
                @click="moveStage(index, 1)"
              >
                ↓
              </AppButton>
              <AppButton
                variant="danger"
                size="sm"
                :test-id="`pipeline-stage-remove-${index}`"
                @click="removeStage(index)"
              >
                {{ t("rules.pipeline.removeStageAction") }}
              </AppButton>
            </div>
          </div>
          <div class="sl-form-grid" style="grid-template-columns: repeat(3, minmax(0, 1fr))">
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.pipeline.fieldStageId") }}</span>
              <input
                v-model="stage.stageId"
                class="sl-input"
                :data-test="`pipeline-editor-stage-id-${index}`"
              />
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.pipeline.fieldKind") }}</span>
              <select
                v-model="stage.kind"
                class="sl-select"
                :data-test="`pipeline-editor-stage-kind-${index}`"
              >
                <option v-for="kind in STAGE_KINDS" :key="kind" :value="kind">
                  {{ kindLabel(kind) }}
                </option>
              </select>
            </label>
            <label v-if="stage.kind === 'rule_hook'" class="sl-field">
              <span class="sl-field__label">{{ t("rules.pipeline.fieldHook") }}</span>
              <select
                v-model="stage.hook"
                class="sl-select"
                :data-test="`pipeline-editor-stage-hook-${index}`"
              >
                <option v-for="hook in HOOKS" :key="hook" :value="hook">
                  {{ hookLabel(hook) }}
                </option>
              </select>
            </label>
            <label v-else class="sl-field">
              <span class="sl-field__label">{{ t("rules.pipeline.fieldProvider") }}</span>
              <input
                v-model="stage.provider"
                class="sl-input"
                :placeholder="t('rules.pipeline.fieldProviderPlaceholder')"
                :data-test="`pipeline-editor-stage-provider-${index}`"
              />
            </label>
          </div>
          <div class="sl-form-grid" style="grid-template-columns: repeat(3, minmax(0, 1fr))">
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.pipeline.fieldFailurePolicy") }}</span>
              <select
                v-model="stage.failurePolicy"
                class="sl-select"
                :data-test="`pipeline-editor-stage-failure-${index}`"
              >
                <option value="">{{ t("rules.pipeline.failureDefault") }}</option>
                <option value="required">{{ t("rules.pipeline.failureRequired") }}</option>
                <option value="fail_open">{{ t("rules.pipeline.failureFailOpen") }}</option>
              </select>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.pipeline.fieldTimeout") }}</span>
              <input
                v-model="stage.timeoutMs"
                class="sl-input"
                type="number"
                :data-test="`pipeline-editor-stage-timeout-${index}`"
              />
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.pipeline.fieldMaxCandidates") }}</span>
              <input
                v-model="stage.maxCandidates"
                class="sl-input"
                type="number"
                :data-test="`pipeline-editor-stage-max-${index}`"
              />
            </label>
          </div>
          <div class="sl-stack" style="gap: 6px">
            <div class="sl-inline" style="justify-content: space-between; align-items: center">
              <span class="sl-field__label">{{ t("rules.pipeline.tunablesTitle") }}</span>
              <AppButton
                variant="secondary"
                size="sm"
                :test-id="`pipeline-stage-add-tunable-${index}`"
                @click="addTunable(stage)"
              >
                {{ t("rules.pipeline.addTunableAction") }}
              </AppButton>
            </div>
            <p v-if="stage.tunables.length === 0" class="sl-field__hint">
              {{ t("rules.pipeline.noTunables") }}
            </p>
            <div
              v-for="(tunable, tunableIndex) in stage.tunables"
              :key="tunableIndex"
              class="sl-form-grid"
              style="grid-template-columns: 1.2fr 0.8fr 0.8fr 0.8fr 0.8fr 1.2fr auto"
              :data-test="`pipeline-editor-tunable-${index}-${tunableIndex}`"
            >
              <input
                v-model="tunable.key"
                class="sl-input"
                :placeholder="t('rules.pipeline.tunableKeyPlaceholder')"
                :data-test="`pipeline-tunable-key-${index}-${tunableIndex}`"
              />
              <select
                v-model="tunable.type"
                class="sl-select"
                :data-test="`pipeline-tunable-type-${index}-${tunableIndex}`"
              >
                <option value="number">number</option>
                <option value="boolean">boolean</option>
                <option value="string">string</option>
              </select>
              <input
                v-model="tunable.defaultValue"
                class="sl-input"
                :placeholder="t('rules.pipeline.tunableDefaultPlaceholder')"
                :data-test="`pipeline-tunable-default-${index}-${tunableIndex}`"
              />
              <input
                v-if="tunable.type === 'number'"
                v-model="tunable.min"
                class="sl-input"
                placeholder="min"
                :data-test="`pipeline-tunable-min-${index}-${tunableIndex}`"
              />
              <input
                v-if="tunable.type === 'number'"
                v-model="tunable.max"
                class="sl-input"
                placeholder="max"
                :data-test="`pipeline-tunable-max-${index}-${tunableIndex}`"
              />
              <input
                v-if="tunable.type === 'string'"
                v-model="tunable.enumText"
                class="sl-input"
                placeholder="enum, comma"
                :data-test="`pipeline-tunable-enum-${index}-${tunableIndex}`"
              />
              <AppButton
                variant="danger"
                size="sm"
                :test-id="`pipeline-tunable-remove-${index}-${tunableIndex}`"
                @click="removeTunable(stage, tunableIndex)"
              >
                ×
              </AppButton>
            </div>
          </div>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rules.pipeline.fieldConfig") }}</span>
            <textarea
              v-model="stage.configText"
              class="sl-textarea"
              rows="2"
              :data-test="`pipeline-editor-stage-config-${index}`"
            />
          </label>
        </div>
      </section>

      <section class="sl-card sl-stack" data-test="pipeline-topology">
        <h2 class="sl-card__title">{{ t("rules.pipeline.topologyTitle") }}</h2>
        <p v-if="!displayDefinition || displayDefinition.stages.length === 0" class="sl-card__description">
          {{ t("rules.pipeline.topologyEmpty") }}
        </p>
        <div
          v-for="(stage, index) in displayDefinition?.stages ?? []"
          :key="stage.stage_id"
          class="sl-card sl-stack"
          style="gap: 6px"
          :data-test="`pipeline-stage-${stage.stage_id}`"
        >
          <div class="sl-inline" style="flex-wrap: wrap">
            <StatusBadge :label="String(index + 1)" tone="info" />
            <strong>{{ stage.stage_id }}</strong>
            <StatusBadge :label="kindLabel(stage.kind)" :tone="kindTone(stage.kind)" />
            <span v-if="stage.provider" class="sl-field__hint">
              {{ t("rules.pipeline.stageProvider") }}: {{ providerLabel(stage.provider) }}
            </span>
            <span v-if="stage.hook" class="sl-field__hint">
              {{ t("rules.pipeline.stageHook") }}: {{ hookLabel(stage.hook) }}
            </span>
          </div>
          <div class="sl-inline" style="flex-wrap: wrap; gap: 8px">
            <StatusBadge
              :label="failureLabel(stage)"
              :tone="failurePolicy(stage) === 'required' ? 'danger' : 'warning'"
            />
            <span v-if="stage.timeout_ms" class="sl-field__hint">
              {{ t("rules.pipeline.stageTimeout", { ms: stage.timeout_ms }) }}
            </span>
            <span v-if="stage.max_candidates" class="sl-field__hint">
              {{ t("rules.pipeline.stageMaxCandidates", { count: stage.max_candidates }) }}
            </span>
          </div>
          <div v-if="stage.hook" class="sl-inline" style="flex-wrap: wrap; gap: 6px">
            <span class="sl-field__hint">{{ t("rules.pipeline.stageRuleTypes") }}:</span>
            <StatusBadge
              v-for="type in stageHookTypes(stage)"
              :key="type"
              :label="ruleTypeLabel(type)"
              tone="info"
            />
          </div>
          <div v-if="tunableEntries(stage).length > 0" class="sl-inline" style="flex-wrap: wrap; gap: 6px">
            <span class="sl-field__hint">{{ t("rules.pipeline.tunablesTitle") }}:</span>
            <code v-for="[key, value] in tunableEntries(stage)" :key="key" style="font-size: 11.5px">
              {{ key }}={{ value }}
            </code>
          </div>
        </div>
      </section>

      <section v-if="selectedProfile" class="sl-card sl-stack" data-test="pipeline-versions">
        <h2 class="sl-card__title">{{ t("rules.pipeline.versionsTitle") }}</h2>
        <p v-if="versionsLoading" class="sl-field__hint">{{ t("common.loading") }}</p>
        <p v-else-if="versions.length === 0" class="sl-card__description">
          {{ t("rules.pipeline.versionsEmpty") }}
        </p>
        <div
          v-for="version in versions"
          :key="version.pipeline_version"
          class="sl-inline"
          style="flex-wrap: wrap; gap: 8px"
          :data-test="`pipeline-version-${version.pipeline_version}`"
        >
          <StatusBadge
            :label="version.status === 'active' ? t('rules.pipeline.statusActive') : t('rules.pipeline.statusSuperseded')"
            :tone="version.status === 'active' ? 'success' : 'neutral'"
          />
          <code>{{ version.pipeline_version }}</code>
          <span class="sl-field__hint">seq {{ version.seq }} · {{ version.created_at }}</span>
          <AppButton
            v-if="isSuperseded(version)"
            variant="secondary"
            size="sm"
            :test-id="`pipeline-activate-${version.pipeline_version}`"
            :loading="actionBusy"
            @click="activateVersion(version)"
          >
            {{ t("rules.pipeline.activateAction") }}
          </AppButton>
        </div>
      </section>

      <section class="sl-card sl-stack" data-test="pipeline-hooks">
        <div class="sl-inline" style="justify-content: space-between; align-items: center">
          <h2 class="sl-card__title">{{ t("rules.pipeline.hooksTitle") }}</h2>
          <router-link class="sl-link" to="/rules/rulesets" data-test="pipeline-rulesets-link">
            {{ t("rules.pipeline.viewRulesetsLink") }}
          </router-link>
        </div>
        <p class="sl-card__description">{{ t("rules.pipeline.hooksHint") }}</p>
        <p v-if="rulesError" class="sl-form-error" role="alert">{{ rulesError }}</p>
        <table class="sl-table" :aria-busy="rulesLoading ? 'true' : undefined">
          <thead>
            <tr>
              <th>{{ t("rules.pipeline.hook") }}</th>
              <th>{{ t("rules.pipeline.hookRuleTypes") }}</th>
              <th>{{ t("rules.pipeline.hookRuleCount") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="entry in catalog.hooks"
              :key="entry.hook"
              :data-test="`pipeline-hook-${entry.hook}`"
            >
              <td>{{ hookLabel(entry.hook) }}</td>
              <td>
                <div class="sl-inline" style="flex-wrap: wrap; gap: 4px">
                  <StatusBadge
                    v-for="type in entry.rule_types"
                    :key="type"
                    :label="ruleTypeLabel(type)"
                    tone="info"
                  />
                </div>
                <div
                  v-for="rule in rulesForHook(entry.hook)"
                  :key="rule.id"
                  class="sl-field__hint"
                  :data-test="`pipeline-hook-rule-${rule.id}`"
                >
                  {{ ruleLabel(rule) }}
                </div>
              </td>
              <td data-test="pipeline-hook-count">{{ ruleCountForHook(entry.hook) }}</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section class="sl-card sl-stack" data-test="pipeline-providers">
        <h2 class="sl-card__title">{{ t("rules.pipeline.providerTitle") }}</h2>
        <p class="sl-card__description">{{ t("rules.pipeline.providerHint") }}</p>
        <div class="sl-grid" style="grid-template-columns: repeat(2, minmax(0, 1fr))">
          <div
            v-for="slot in catalog.provider_slots"
            :key="slot.kind"
            class="sl-card sl-stack"
            style="gap: 6px"
            :data-test="`pipeline-provider-${slot.kind}`"
          >
            <div class="sl-inline">
              <strong>{{ kindLabel(slot.kind) }}</strong>
              <span class="sl-field__hint">{{ slot.kind }}</span>
            </div>
            <div class="sl-inline" style="flex-wrap: wrap; gap: 6px">
              <span class="sl-field__hint">{{ t("rules.pipeline.providerBuiltin") }}:</span>
              <StatusBadge
                v-for="name in slot.builtin"
                :key="`builtin-${name}`"
                :label="providerLabel(name)"
                tone="success"
              />
              <span v-if="slot.builtin.length === 0" class="sl-field__hint">—</span>
            </div>
            <div class="sl-inline" style="flex-wrap: wrap; gap: 6px">
              <span class="sl-field__hint">{{ t("rules.pipeline.providerExternal") }}:</span>
              <StatusBadge
                v-for="name in slot.external"
                :key="`external-${name}`"
                :label="providerLabel(name)"
                tone="accent"
              />
              <span v-if="slot.external.length === 0" class="sl-field__hint">—</span>
            </div>
          </div>
        </div>
        <p class="sl-card__description" data-test="pipeline-config-note">
          {{ t("rules.pipeline.configNoteBody") }}
        </p>
      </section>
    </template>
  </div>
</template>

<style scoped>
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
  font-weight: 600;
  color: var(--on-accent);
  white-space: nowrap;
  overflow: hidden;
  border-right: 1px solid var(--surface);
}

.pipeline-flow-bar__segment:last-child {
  border-right: none;
}

.pipeline-flow-bar__segment.is-experiment {
  background: var(--accent-fill);
}

.pipeline-flow-bar__segment.is-custom {
  background: var(--signal);
}

.pipeline-flow-bar__segment.is-default {
  background: var(--info);
}

.pipeline-flow-row {
  display: grid;
  grid-template-columns: minmax(220px, 0.9fr) auto minmax(0, 2.4fr);
  gap: var(--space-3);
  align-items: center;
  padding: var(--space-3);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface);
}

.pipeline-flow-source,
.pipeline-flow-target {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.pipeline-flow-arrow {
  font-size: 22px;
  color: var(--accent);
  line-height: 1;
}

.pipeline-flow-stages {
  display: flex;
  align-items: stretch;
  gap: 6px;
  overflow-x: auto;
  padding-bottom: 4px;
}

.pipeline-flow-stage {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 152px;
  max-width: 240px;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
}

.pipeline-flow-stage.is-hook {
  border-color: var(--accent-line);
  background: var(--accent-soft);
}

.pipeline-flow-stage-arrow {
  align-self: center;
  color: var(--text-faint);
}

.pipeline-flow-rule-group {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.pipeline-flow-rule {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
}

@media (max-width: 960px) {
  .pipeline-flow-row {
    grid-template-columns: 1fr;
  }

  .pipeline-flow-arrow {
    transform: rotate(90deg);
    align-self: start;
  }
}
</style>
