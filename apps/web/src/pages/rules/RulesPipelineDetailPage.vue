<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElInput,
  ElMessage,
  ElOption,
  ElSelect,
  ElTabPane,
  ElTable,
  ElTableColumn,
  ElTabs,
} from "element-plus";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import {
  rulesApi,
  type PipelineCatalogResponse,
  type PipelineProfile,
  type PipelineRulesetBinding,
  type PipelineStageDefinition,
  type PipelineStageKind,
  type PipelineTunableSpec,
  type PipelineVersion,
  type RuleItem,
  type RuleSet,
  type RuleType,
} from "../../api/client";
import { useProjectStore } from "../../stores/project";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { BreadcrumbItem, StatusTone } from "../../ui-kit/types";
import { formatTime } from "../../utils/format";

const { t, te } = useI18n();
const route = useRoute();
const router = useRouter();
const projectStore = useProjectStore();

const STAGE_KINDS: readonly PipelineStageKind[] = [
  "recall",
  "rank",
  "rerank",
  "ad_mix",
  "rule_hook",
];
const HOOKS = ["pre_recall", "post_recall", "score_adjust", "finalize"] as const;

interface TunableDraft {
  key: string;
  type: "number" | "boolean" | "string";
  defaultValue: string;
  min: string;
  max: string;
  enumText: string;
}

interface StageDraft {
  uid: number;
  stageId: string;
  kind: PipelineStageKind;
  provider: string;
  hook: string;
  failurePolicy: "" | "required" | "fail_open";
  timeoutMs: string;
  maxCandidates: string;
  tunables: TunableDraft[];
  configText: string;
  expanded: boolean;
}

let nextStageUid = 1;

const profileId = computed(() => String(route.params.id ?? ""));
const activeTab = ref<"stages" | "bindings" | "versions">("stages");
const loading = ref(false);
const loadError = ref("");
const saving = ref(false);
const actionError = ref("");

const profile = ref<PipelineProfile | null>(null);
const catalog = ref<PipelineCatalogResponse | null>(null);
const versions = ref<PipelineVersion[]>([]);
const allRulesets = ref<RuleSet[]>([]);
const boundRulesets = ref<PipelineRulesetBinding[]>([]);
const rulesByRuleset = ref<Record<string, RuleItem[]>>({});

const editName = ref("");
const editDescription = ref("");
const editBudgetTimeout = ref("");
const editBudgetMax = ref("");
const stages = ref<StageDraft[]>([]);
const newStageKind = ref<PipelineStageKind>("recall");

const savedStagesSignature = ref("");
const savedBindingsSignature = ref("");

const addRulesetId = ref("");
const bindingsSaving = ref(false);

const releaseModalVisible = ref(false);
const releaseBusy = ref(false);

const approveModalVisible = ref(false);
const approveTargetVersion = ref("");
const approveBusy = ref(false);

const rollbackModalVisible = ref(false);
const rollbackTargetVersion = ref("");
const rollbackReason = ref("");
const rollbackBusy = ref(false);

const breadcrumbs = computed<BreadcrumbItem[]>(() => [
  { label: t("rules.pipeline.title"), to: "/rules/pipeline" },
  { label: profile.value?.name ?? t("rules.pipeline.detailTitle") },
]);

function stagesSignature(): string {
  return JSON.stringify({
    name: editName.value,
    description: editDescription.value,
    budgetTimeout: editBudgetTimeout.value,
    budgetMax: editBudgetMax.value,
    stages: stages.value.map((s) => ({
      stageId: s.stageId,
      kind: s.kind,
      provider: s.provider,
      hook: s.hook,
      failurePolicy: s.failurePolicy,
      timeoutMs: s.timeoutMs,
      maxCandidates: s.maxCandidates,
      tunables: s.tunables,
      configText: s.configText,
    })),
  });
}

function bindingsSignature(): string {
  return JSON.stringify(boundRulesets.value.map((b) => b.ruleset_id));
}

const isStagesDirty = computed(
  () => Boolean(savedStagesSignature.value) && stagesSignature() !== savedStagesSignature.value,
);
const isBindingsDirty = computed(
  () => Boolean(savedBindingsSignature.value) && bindingsSignature() !== savedBindingsSignature.value,
);

function providerOptionsForKind(kind: PipelineStageKind): string[] {
  const slot = catalog.value?.provider_slots?.find((s) => s.kind === kind);
  if (!slot) return [];
  return [...(slot.builtin ?? []), ...(slot.external ?? [])];
}

function providerOptionLabel(name: string): string {
  const key = `rules.pipeline.providers.${name}`;
  return te(key) ? `${t(key)} (${name})` : name;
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
    uid: nextStageUid++,
    stageId: stage.stage_id,
    kind: stage.kind,
    provider: stage.provider ?? "",
    hook: stage.hook ?? (stage.kind === "rule_hook" ? "pre_recall" : ""),
    failurePolicy: stage.failure_policy ?? "",
    timeoutMs: stage.timeout_ms === undefined ? "" : String(stage.timeout_ms),
    maxCandidates: stage.max_candidates === undefined ? "" : String(stage.max_candidates),
    tunables: toTunableDrafts(stage.tunables),
    configText: stage.config ? JSON.stringify(stage.config, null, 2) : "",
    expanded: false,
  };
}

function hydrateEditor(p: PipelineProfile) {
  editName.value = p.name;
  editDescription.value = p.description ?? "";
  editBudgetTimeout.value = p.draft.budget?.timeout_ms ? String(p.draft.budget.timeout_ms) : "";
  editBudgetMax.value = p.draft.budget?.max_candidates ? String(p.draft.budget.max_candidates) : "";
  stages.value = p.draft.stages.map(toStageDraft);
  boundRulesets.value = [...(p.ruleset_bindings ?? [])];
  savedStagesSignature.value = stagesSignature();
  savedBindingsSignature.value = bindingsSignature();
}

async function loadBoundRulesPreview() {
  const next: Record<string, RuleItem[]> = {};
  await Promise.all(
    boundRulesets.value.map(async (b) => {
      try {
        next[b.ruleset_id] = await rulesApi.listRules(b.ruleset_id);
      } catch {
        next[b.ruleset_id] = [];
      }
    }),
  );
  rulesByRuleset.value = next;
}

async function loadAll() {
  if (!profileId.value) return;
  loading.value = true;
  loadError.value = "";
  try {
    const [p, cat, vs, rsList] = await Promise.all([
      rulesApi.getPipelineProfile(profileId.value),
      rulesApi.getPipelineCatalog(),
      rulesApi.listPipelineVersions(profileId.value),
      rulesApi.listRulesets(
        projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
      ),
    ]);
    profile.value = p;
    catalog.value = cat;
    versions.value = vs;
    allRulesets.value = rsList;
    hydrateEditor(p);
    await loadBoundRulesPreview();
  } catch {
    loadError.value = t("rules.pipeline.loadFailed");
  } finally {
    loading.value = false;
  }
}

watch(profileId, () => {
  void loadAll();
});

onMounted(loadAll);

const hookMap = computed<Record<string, string>>(
  () => (catalog.value?.rule_hook_for_type ?? {}) as Record<RuleType, string>,
);

const availableRulesets = computed(() =>
  allRulesets.value.filter(
    (rs) => !boundRulesets.value.some((b) => b.ruleset_id === rs.id),
  ),
);

const presentHooks = computed(() => {
  const set = new Set<string>();
  for (const s of stages.value) {
    if (s.kind === "rule_hook" && s.hook) set.add(s.hook);
  }
  return set;
});

const rulesByHook = computed(() => {
  const map: Record<string, Array<{ rulesetName: string; rulesetId: string; rule: RuleItem }>> = {};
  for (const hook of HOOKS) map[hook] = [];
  for (const binding of boundRulesets.value) {
    for (const rule of rulesByRuleset.value[binding.ruleset_id] ?? []) {
      const typeStr = String(rule.type);
      const hook = hookMap.value[typeStr] ?? (typeStr === "filter" ? "post_recall" : "");
      if (!hook) continue;
      if (!map[hook]) map[hook] = [];
      map[hook]!.push({
        rulesetName: binding.ruleset_name,
        rulesetId: binding.ruleset_id,
        rule,
      });
    }
  }
  return map;
});

function addStage() {
  stages.value.push({
    uid: nextStageUid++,
    stageId: "",
    kind: newStageKind.value,
    provider: providerOptionsForKind(newStageKind.value)[0] ?? "",
    hook: newStageKind.value === "rule_hook" ? "pre_recall" : "",
    failurePolicy: "",
    timeoutMs: "",
    maxCandidates: "",
    tunables: [],
    configText: "",
    expanded: true,
  });
}

function removeStage(index: number) {
  stages.value.splice(index, 1);
}

function moveStage(index: number, delta: number) {
  const target = index + delta;
  if (target < 0 || target >= stages.value.length) return;
  const [item] = stages.value.splice(index, 1);
  if (item) stages.value.splice(target, 0, item);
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

function removeTunable(stage: StageDraft, idx: number) {
  stage.tunables.splice(idx, 1);
}

function buildStagesPayload():
  | { ok: true; stages: PipelineStageDefinition[] }
  | { ok: false; message: string } {
  const out: PipelineStageDefinition[] = [];
  for (let i = 0; i < stages.value.length; i += 1) {
    const s = stages.value[i]!;
    const stageId = s.stageId.trim();
    if (!stageId) {
      return { ok: false, message: t("rules.pipeline.validation.stageIdRequired", { index: i + 1 }) };
    }
    const def: PipelineStageDefinition = { stage_id: stageId, kind: s.kind };
    if (s.kind === "rule_hook") {
      if (!s.hook) return { ok: false, message: t("rules.pipeline.validation.hookRequired", { index: i + 1 }) };
      def.hook = s.hook;
    } else {
      const provider = s.provider.trim();
      if (!provider) {
        return { ok: false, message: t("rules.pipeline.validation.providerRequired", { index: i + 1 }) };
      }
      def.provider = provider;
    }
    if (s.failurePolicy) def.failure_policy = s.failurePolicy;
    if (s.timeoutMs.trim() !== "") {
      const num = Number(s.timeoutMs);
      if (!Number.isFinite(num) || num <= 0) {
        return { ok: false, message: t("rules.pipeline.validation.timeoutInvalid", { index: i + 1 }) };
      }
      def.timeout_ms = num;
    }
    if (s.maxCandidates.trim() !== "") {
      const num = Number(s.maxCandidates);
      if (!Number.isInteger(num) || num <= 0) {
        return { ok: false, message: t("rules.pipeline.validation.maxCandidatesInvalid", { index: i + 1 }) };
      }
      def.max_candidates = num;
    }
    if (s.tunables.length > 0) {
      const tunables: Record<string, PipelineTunableSpec> = {};
      for (const row of s.tunables) {
        const key = row.key.trim();
        if (!key) {
          return { ok: false, message: t("rules.pipeline.validation.tunableInvalid", { index: i + 1 }) };
        }
        if (row.type === "number") {
          const val = Number(row.defaultValue);
          if (!Number.isFinite(val)) {
            return { ok: false, message: t("rules.pipeline.validation.tunableInvalid", { index: i + 1 }) };
          }
          const spec: PipelineTunableSpec = { type: "number", default: val };
          if (row.min.trim() !== "") spec.min = Number(row.min);
          if (row.max.trim() !== "") spec.max = Number(row.max);
          tunables[key] = spec;
        } else if (row.type === "boolean") {
          tunables[key] = { type: "boolean", default: row.defaultValue.trim() === "true" };
        } else {
          const enumVals = row.enumText.split(",").map((x) => x.trim()).filter(Boolean);
          tunables[key] = {
            type: "string",
            default: row.defaultValue,
            ...(enumVals.length > 0 ? { enum: enumVals } : {}),
          };
        }
      }
      def.tunables = tunables;
    }
    if (s.configText.trim() !== "") {
      try {
        const parsed = JSON.parse(s.configText) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return { ok: false, message: t("rules.pipeline.validation.configInvalid", { index: i + 1 }) };
        }
        def.config = parsed as Record<string, unknown>;
      } catch {
        return { ok: false, message: t("rules.pipeline.validation.configInvalid", { index: i + 1 }) };
      }
    }
    out.push(def);
  }
  if (out.length === 0) {
    return { ok: false, message: t("rules.pipeline.validation.stagesRequired") };
  }
  return { ok: true, stages: out };
}

async function saveDraft(): Promise<boolean> {
  if (!profile.value) return false;
  actionError.value = "";
  const built = buildStagesPayload();
  if (!built.ok) {
    actionError.value = built.message;
    return false;
  }
  const budget: Record<string, number> = {};
  if (editBudgetTimeout.value.trim() !== "") budget.timeout_ms = Number(editBudgetTimeout.value);
  if (editBudgetMax.value.trim() !== "") budget.max_candidates = Number(editBudgetMax.value);
  saving.value = true;
  try {
    const saved = await rulesApi.updatePipelineProfile(profile.value.id, {
      name: editName.value.trim() || profile.value.slug,
      description: editDescription.value.trim() || null,
      stages: built.stages,
      ...(Object.keys(budget).length > 0 ? { budget } : {}),
    });
    profile.value = saved;
    savedStagesSignature.value = stagesSignature();
    ElMessage.success(t("rules.pipeline.editorSaved"));
    return true;
  } catch (error) {
    actionError.value = `${t("rules.pipeline.saveFailed")}${error instanceof Error && error.message ? `: ${error.message}` : ""}`;
    return false;
  } finally {
    saving.value = false;
  }
}

function addRulesetBinding() {
  const rs = allRulesets.value.find((entry) => entry.id === addRulesetId.value);
  if (!rs) return;
  boundRulesets.value.push({
    id: `pending-${rs.id}`,
    ruleset_id: rs.id,
    ruleset_slug: rs.slug,
    ruleset_name: rs.name,
    active_ruleset_version: rs.active_ruleset_version,
    rule_count: rs.rule_count ?? 0,
    priority_order: boundRulesets.value.length,
  });
  addRulesetId.value = "";
  void loadBoundRulesPreview();
}

function moveBinding(index: number, delta: number) {
  const target = index + delta;
  if (target < 0 || target >= boundRulesets.value.length) return;
  const [item] = boundRulesets.value.splice(index, 1);
  if (item) boundRulesets.value.splice(target, 0, item);
}

function removeBinding(index: number) {
  boundRulesets.value.splice(index, 1);
  void loadBoundRulesPreview();
}

async function saveBindings(): Promise<boolean> {
  if (!profile.value) return false;
  bindingsSaving.value = true;
  actionError.value = "";
  try {
    const saved = await rulesApi.setPipelineRulesets(
      profile.value.id,
      boundRulesets.value.map((b) => b.ruleset_id),
    );
    boundRulesets.value = saved;
    savedBindingsSignature.value = bindingsSignature();
    await loadBoundRulesPreview();
    ElMessage.success(t("rules.pipeline.bindingsSaved"));
    return true;
  } catch {
    actionError.value = t("rules.pipeline.bindingsSaveFailed");
    return false;
  } finally {
    bindingsSaving.value = false;
  }
}

async function submitCreateRelease(saveFirst = false) {
  if (!profile.value) return;
  releaseBusy.value = true;
  actionError.value = "";
  try {
    if (saveFirst) {
      if (isStagesDirty.value && !(await saveDraft())) return;
      if (isBindingsDirty.value && !(await saveBindings())) return;
    }
    const res = await rulesApi.createPipelineRelease(profile.value.id);
    releaseModalVisible.value = false;
    ElMessage.success(
      t("rules.pipeline.releaseCreated", { version: res.version.pipeline_version }),
    );
    await loadAll();
    activeTab.value = "versions";
  } catch (error) {
    actionError.value = `${t("rules.pipeline.releaseCreateFailed")}${error instanceof Error && error.message ? `: ${error.message}` : ""}`;
  } finally {
    releaseBusy.value = false;
  }
}

function openSubmitApproval(version: string) {
  approveTargetVersion.value = version;
  approveModalVisible.value = true;
}

async function confirmSubmitApproval() {
  approveBusy.value = true;
  actionError.value = "";
  try {
    await rulesApi.submitPipelineApproval(approveTargetVersion.value);
    approveModalVisible.value = false;
    ElMessage.success(
      t("rules.pipeline.submittedApproval", { version: approveTargetVersion.value }),
    );
    await loadAll();
  } catch {
    actionError.value = t("rules.pipeline.submitApprovalFailed");
  } finally {
    approveBusy.value = false;
  }
}

function openRollback(version: string) {
  rollbackTargetVersion.value = version;
  rollbackReason.value = "";
  rollbackModalVisible.value = true;
}

async function confirmRollback() {
  rollbackBusy.value = true;
  actionError.value = "";
  try {
    await rulesApi.rollbackPipelineVersion(
      rollbackTargetVersion.value,
      rollbackReason.value.trim() || undefined,
    );
    rollbackModalVisible.value = false;
    ElMessage.success(t("rules.ia.rolledBackNotice"));
    await loadAll();
  } catch {
    actionError.value = t("rules.ia.rollbackFailedNotice");
  } finally {
    rollbackBusy.value = false;
  }
}

function goSandbox() {
  if (!profile.value) return;
  void router.push({
    path: "/rules/sandbox",
    query: {
      pipeline_profile_id: profile.value.id,
      pipeline_mode: "draft",
    },
  });
}

function versionStatusLabel(status: string): string {
  const map: Record<string, string> = {
    draft: t("rules.pipeline.statusDraft"),
    pending_approval: t("rules.pipeline.statusPendingApproval"),
    published_experiment: t("rules.pipeline.statusPublishedExperiment"),
    active: t("rules.pipeline.statusActive"),
    superseded: t("rules.pipeline.statusSuperseded"),
    rolled_back: t("rules.pipeline.statusRolledBack"),
  };
  return map[status] ?? status;
}

function versionStatusTone(status: string): StatusTone {
  if (status === "active") return "success";
  if (status === "published_experiment") return "accent";
  if (status === "pending_approval" || status === "draft") return "warning";
  if (status === "rolled_back") return "danger";
  return "neutral";
}

function kindLabel(kind: string): string {
  const key = `rules.pipeline.kinds.${kind}`;
  const translated = t(key);
  return translated === key ? kind : translated;
}

function hookLabel(hook: string): string {
  const key = `rules.hooks.${hook}`;
  const translated = t(key);
  return translated === key ? hook : translated;
}

function ruleTypeLabel(type: string): string {
  const key = `rules.ruleTypes.${type}`;
  const translated = t(key);
  return translated === key ? type : translated;
}
</script>

<template>
  <div class="sl-stack" data-test="rules-pipeline-detail-page">
    <PageHeader
      :breadcrumbs="breadcrumbs"
      :title="profile?.name ?? t('rules.pipeline.detailTitle')"
      :subtitle="profile?.description ?? t('rules.pipeline.subtitle')"
      @navigate="router.push"
    >
      <template v-if="profile" #meta>
        <div class="sl-inline sl-wrap">
          <StatusBadge
            :label="t('rules.ia.activeBadgeLabel', { version: profile.active_version ?? t('rules.pipeline.notPublished') })"
            :tone="profile.active_version ? 'success' : 'warning'"
          />
          <StatusBadge
            v-if="isStagesDirty"
            :label="t('rules.ia.dirtyStagesBadge')"
            tone="warning"
            data-test="pipeline-dirty-stages"
          />
          <StatusBadge
            v-if="isBindingsDirty"
            :label="t('rules.ia.dirtyBindingsBadge')"
            tone="warning"
            data-test="pipeline-dirty-bindings"
          />
        </div>
      </template>
      <template #actions>
        <ElButton data-test="pipeline-detail-sandbox" @click="goSandbox">
          {{ t("rules.pipeline.goSandbox") }}
        </ElButton>
        <ElButton
          type="primary"
          data-test="pipeline-detail-create-release"
          @click="releaseModalVisible = true"
        >
          {{ t("rules.pipeline.createReleaseAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <p v-if="actionError" class="sl-form-error" role="alert" data-test="pipeline-detail-error">
      {{ actionError }}
    </p>

    <ErrorState
      v-if="loadError"
      :title="t('common.loadingFailed')"
      :description="loadError"
      :retry-label="t('common.retry')"
      @retry="loadAll"
    />

    <section v-else class="sl-card sl-stack" v-loading="loading">
      <ElTabs v-model="activeTab" data-test="pipeline-detail-tabs">
        <!-- Tab 1: Basic Info & Stage Editor -->
        <ElTabPane :label="t('rules.pipeline.tabStages')" name="stages">
          <div class="sl-stack">
            <div class="sl-form-grid">
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rules.pipeline.editorNameLabel") }}</span>
                <ElInput v-model="editName" data-test="pipeline-editor-name" />
              </label>
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rules.pipeline.editorSlugLabel") }}</span>
                <ElInput :model-value="profile?.slug ?? ''" disabled data-test="pipeline-editor-slug" />
              </label>
            </div>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.pipeline.editorDescriptionLabel") }}</span>
              <ElInput
                v-model="editDescription"
                type="textarea"
                :rows="2"
                data-test="pipeline-editor-description"
              />
            </label>
            <div class="sl-form-grid">
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rules.ia.budgetTimeoutLabel") }}</span>
                <ElInput v-model="editBudgetTimeout" type="number" />
              </label>
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rules.ia.budgetMaxLabel") }}</span>
                <ElInput v-model="editBudgetMax" type="number" />
              </label>
            </div>

            <div class="sl-inline sl-between">
              <h3 class="sl-card__title">{{ t("rules.pipeline.editorStagesTitle") }}</h3>
              <div class="sl-inline sl-wrap">
                <ElSelect v-model="newStageKind" style="width: 140px" data-test="pipeline-add-stage-kind">
                  <ElOption
                    v-for="kind in STAGE_KINDS"
                    :key="kind"
                    :label="kindLabel(kind)"
                    :value="kind"
                  />
                </ElSelect>
                <ElButton size="small" data-test="pipeline-add-stage" @click="addStage">
                  {{ t("rules.pipeline.addStageAction") }}
                </ElButton>
                <ElButton
                  type="primary"
                  size="small"
                  :loading="saving"
                  data-test="pipeline-save-draft"
                  @click="saveDraft"
                >
                  {{ t("rules.pipeline.saveDraftAction") }}
                </ElButton>
              </div>
            </div>

            <div
              v-for="(stage, index) in stages"
              :key="stage.uid"
              class="stage-card"
              :data-test="`pipeline-editor-stage-${index}`"
            >
              <div class="sl-inline sl-between">
                <button
                  type="button"
                  class="stage-summary-btn"
                  @click="stage.expanded = !stage.expanded"
                >
                  <StatusBadge :label="String(index + 1)" tone="neutral" />
                  <strong>{{ stage.stageId || t("rules.pipeline.stageLabel", { index: index + 1 }) }}</strong>
                  <StatusBadge :label="kindLabel(stage.kind)" tone="info" />
                  <span class="sl-field__hint">
                    {{ stage.kind === "rule_hook" ? hookLabel(stage.hook) : stage.provider || "—" }}
                  </span>
                </button>
                <div class="sl-inline">
                  <ElButton size="small" link @click="stage.expanded = !stage.expanded">
                    {{ stage.expanded ? t("rules.ia.stageCollapse") : t("rules.ia.stageExpand") }}
                  </ElButton>
                  <ElButton size="small" :data-test="`pipeline-stage-up-${index}`" @click="moveStage(index, -1)">↑</ElButton>
                  <ElButton size="small" :data-test="`pipeline-stage-down-${index}`" @click="moveStage(index, 1)">↓</ElButton>
                  <ElButton size="small" type="danger" link :data-test="`pipeline-stage-remove-${index}`" @click="removeStage(index)">
                    {{ t("rules.pipeline.removeStageAction") }}
                  </ElButton>
                </div>
              </div>

              <div v-if="stage.expanded" class="sl-stack stage-card__body">
                <div class="sl-form-grid sl-grid--3">
                  <label class="sl-field">
                    <span class="sl-field__label">{{ t("rules.pipeline.fieldStageId") }}</span>
                    <ElInput v-model="stage.stageId" :data-test="`pipeline-editor-stage-id-${index}`" />
                  </label>
                  <label class="sl-field">
                    <span class="sl-field__label">{{ t("rules.pipeline.fieldKind") }}</span>
                    <ElSelect v-model="stage.kind" style="width: 100%" :data-test="`pipeline-editor-stage-kind-${index}`">
                      <ElOption
                        v-for="kind in STAGE_KINDS"
                        :key="kind"
                        :label="kindLabel(kind)"
                        :value="kind"
                      />
                    </ElSelect>
                  </label>
                  <label v-if="stage.kind === 'rule_hook'" class="sl-field">
                    <span class="sl-field__label">{{ t("rules.pipeline.fieldHook") }}</span>
                    <ElSelect v-model="stage.hook" style="width: 100%" :data-test="`pipeline-editor-stage-hook-${index}`">
                      <ElOption
                        v-for="hook in HOOKS"
                        :key="hook"
                        :label="hookLabel(hook)"
                        :value="hook"
                      />
                    </ElSelect>
                  </label>
                  <label v-else class="sl-field">
                    <span class="sl-field__label">{{ t("rules.pipeline.fieldProvider") }}</span>
                    <ElSelect
                      v-model="stage.provider"
                      filterable
                      allow-create
                      default-first-option
                      style="width: 100%"
                      :data-test="`pipeline-editor-stage-provider-${index}`"
                    >
                      <ElOption
                        v-for="prov in providerOptionsForKind(stage.kind)"
                        :key="prov"
                        :label="providerOptionLabel(prov)"
                        :value="prov"
                      />
                    </ElSelect>
                  </label>
                </div>
                <div class="sl-form-grid sl-grid--3">
                  <label class="sl-field">
                    <span class="sl-field__label">{{ t("rules.pipeline.fieldFailurePolicy") }}</span>
                    <ElSelect v-model="stage.failurePolicy" style="width: 100%">
                      <ElOption :label="t('rules.pipeline.failureDefault')" value="" />
                      <ElOption :label="t('rules.pipeline.failureRequired')" value="required" />
                      <ElOption :label="t('rules.pipeline.failureFailOpen')" value="fail_open" />
                    </ElSelect>
                  </label>
                  <label class="sl-field">
                    <span class="sl-field__label">{{ t("rules.pipeline.fieldTimeout") }}</span>
                    <ElInput v-model="stage.timeoutMs" type="number" />
                  </label>
                  <label class="sl-field">
                    <span class="sl-field__label">{{ t("rules.pipeline.fieldMaxCandidates") }}</span>
                    <ElInput v-model="stage.maxCandidates" type="number" />
                  </label>
                </div>
                <div class="sl-stack">
                  <div class="sl-inline sl-between">
                    <span class="sl-field__label">{{ t("rules.pipeline.tunablesTitle") }}</span>
                    <ElButton size="small" @click="addTunable(stage)">
                      {{ t("rules.pipeline.addTunableAction") }}
                    </ElButton>
                  </div>
                  <div v-for="(tunable, tIdx) in stage.tunables" :key="tIdx" class="sl-inline sl-wrap">
                    <ElInput v-model="tunable.key" style="width: 160px" :placeholder="t('rules.pipeline.tunableKeyPlaceholder')" />
                    <ElSelect v-model="tunable.type" style="width: 110px">
                      <ElOption :label="t('rules.ia.tunableTypeNumber')" value="number" />
                      <ElOption :label="t('rules.ia.tunableTypeBoolean')" value="boolean" />
                      <ElOption :label="t('rules.ia.tunableTypeString')" value="string" />
                    </ElSelect>
                    <ElInput v-model="tunable.defaultValue" style="width: 160px" :placeholder="t('rules.pipeline.tunableDefaultPlaceholder')" />
                    <ElButton size="small" type="danger" link @click="removeTunable(stage, tIdx)">×</ElButton>
                  </div>
                </div>
                <label class="sl-field">
                  <span class="sl-field__label">{{ t("rules.pipeline.fieldConfig") }}</span>
                  <ElInput v-model="stage.configText" type="textarea" :rows="2" />
                </label>
              </div>
            </div>
          </div>
        </ElTabPane>

        <!-- Tab 2: Bound Rulesets & Hook Hits -->
        <ElTabPane :label="t('rules.pipeline.tabBindings')" name="bindings">
          <div class="sl-stack" data-test="pipeline-bindings-panel">
            <div>
              <h3 class="sl-card__title">{{ t("rules.pipeline.bindingsTitle") }}</h3>
              <p class="sl-card__description">{{ t("rules.pipeline.bindingsHint") }}</p>
            </div>

            <div class="sl-inline sl-wrap">
              <ElSelect
                v-model="addRulesetId"
                filterable
                :placeholder="t('rules.pipeline.bindingsAddPlaceholder')"
                style="min-width: 260px"
                data-test="pipeline-binding-select"
              >
                <ElOption
                  v-for="rs in availableRulesets"
                  :key="rs.id"
                  :label="`${rs.name} (${rs.slug})`"
                  :value="rs.id"
                />
              </ElSelect>
              <ElButton data-test="pipeline-binding-add" @click="addRulesetBinding">
                {{ t("rules.pipeline.bindingsAddAction") }}
              </ElButton>
              <ElButton
                type="primary"
                :loading="bindingsSaving"
                data-test="pipeline-binding-save"
                @click="saveBindings"
              >
                {{ t("rules.pipeline.bindingsSaveAction") }}
              </ElButton>
            </div>

            <p v-if="boundRulesets.length === 0" class="sl-field__hint">
              {{ t("rules.pipeline.bindingsEmpty") }}
            </p>
            <ElTable v-else :data="boundRulesets" row-key="ruleset_id" data-test="pipeline-bindings-table">
              <ElTableColumn :label="t('rules.ia.orderLabel')" width="80">
                <template #default="{ $index }">{{ $index + 1 }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('rules.ia.rulesetLabel')" min-width="200">
                <template #default="{ row }">
                  <ElButton link @click="router.push(`/rules/rulesets/${row.ruleset_id}`)">
                    {{ row.ruleset_name }} ({{ row.ruleset_slug }})
                  </ElButton>
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('rules.ia.activeVersionLabel')" width="200">
                <template #default="{ row }">
                  <code>{{ row.active_ruleset_version ?? t("rules.ia.unpublishedLabel") }}</code>
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('rules.ia.ruleCountLabel')" width="90">
                <template #default="{ row }">{{ row.rule_count }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('rules.ia.actionsLabel')" width="180">
                <template #default="{ $index }">
                  <div class="sl-inline">
                    <ElButton size="small" @click="moveBinding($index, -1)">↑</ElButton>
                    <ElButton size="small" @click="moveBinding($index, 1)">↓</ElButton>
                    <ElButton size="small" type="danger" link @click="removeBinding($index)">{{ t("rules.ia.removeAction") }}</ElButton>
                  </div>
                </template>
              </ElTableColumn>
            </ElTable>

            <h3 class="sl-card__title">{{ t("rules.ia.hookPreviewTitle") }}</h3>
            <div class="sl-grid sl-grid--2">
              <div v-for="hook in HOOKS" :key="hook" class="sl-card sl-stack">
                <div class="sl-inline sl-between">
                  <strong>{{ hookLabel(hook) }}</strong>
                  <StatusBadge
                    :label="presentHooks.has(hook) ? t('rules.ia.hookMounted') : t('rules.ia.hookSkipped')"
                    :tone="presentHooks.has(hook) ? 'success' : 'warning'"
                  />
                </div>
                <p v-if="(rulesByHook[hook] ?? []).length === 0" class="sl-field__hint">
                  {{ t("rules.pipeline.noMatchedRules") }}
                </p>
                <div
                  v-for="entry in rulesByHook[hook] ?? []"
                  :key="entry.rule.id"
                  class="sl-inline sl-wrap"
                >
                  <StatusBadge :label="ruleTypeLabel(entry.rule.type)" tone="info" />
                  <span class="sl-field__hint">{{ entry.rulesetName }}</span>
                  <code>{{ entry.rule.match?.pattern || "*" }}</code>
                </div>
              </div>
            </div>
          </div>
        </ElTabPane>

        <!-- Tab 3: Versions & Releases -->
        <ElTabPane :label="t('rules.pipeline.tabVersions')" name="versions">
          <div class="sl-stack" data-test="pipeline-versions">
            <div class="sl-inline sl-between">
              <p class="sl-card__description">{{ t("rules.ia.versionsGovernanceHint") }}</p>
              <ElButton link @click="router.push('/rules/releases')">
                {{ t("rules.pipeline.goApprovalsAction") }} →
              </ElButton>
            </div>
            <ElTable :data="versions" row-key="pipeline_version" :empty-text="t('rules.pipeline.versionsEmpty')">
              <ElTableColumn :label="t('rules.ia.versionLabel')" width="200">
                <template #default="{ row }">
                  <code>{{ row.pipeline_version }}</code>
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('rules.ia.statusLabel')" width="130">
                <template #default="{ row }">
                  <StatusBadge :label="versionStatusLabel(row.status)" :tone="versionStatusTone(row.status)" />
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('rules.ia.snapshotBindingsLabel')" width="140">
                <template #default="{ row }">{{ (row.ruleset_bindings ?? []).length }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('rules.ia.createdAtLabel')" width="180">
                <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('rules.ia.actionsLabel')" min-width="220">
                <template #default="{ row }">
                  <div class="sl-inline sl-wrap">
                    <ElButton
                      v-if="row.status === 'draft'"
                      size="small"
                      type="primary"
                      :data-test="`pipeline-submit-approval-${row.pipeline_version}`"
                      @click="openSubmitApproval(row.pipeline_version)"
                    >
                      {{ t("rules.pipeline.submitApprovalAction") }}
                    </ElButton>
                    <ElButton
                      v-if="row.status === 'pending_approval'"
                      size="small"
                      @click="router.push('/rules/releases')"
                    >
                      {{ t("rules.pipeline.goApprovalsAction") }}
                    </ElButton>
                    <ElButton
                      v-if="row.status === 'active' || row.status === 'published_experiment'"
                      size="small"
                      type="danger"
                      plain
                      @click="openRollback(row.pipeline_version)"
                    >
                      {{ t("rules.ia.rollbackAction") }}
                    </ElButton>
                  </div>
                </template>
              </ElTableColumn>
            </ElTable>
          </div>
        </ElTabPane>
      </ElTabs>
    </section>

    <!-- Create Release Snapshot Modal -->
    <ElDialog
      v-model="releaseModalVisible"
      :title="t('rules.pipeline.createReleaseAction')"
      width="500px"
      :close-on-click-modal="false"
      data-test="pipeline-release-dialog"
    >
      <div class="sl-stack">
        <p class="sl-card__description">
          {{ t("rules.ia.createReleaseModalDesc", { count: boundRulesets.length }) }}
        </p>
        <p
          v-if="isStagesDirty || isBindingsDirty"
          class="sl-banner sl-banner--warning"
          data-test="pipeline-release-dirty-warning"
        >
          {{ t("rules.ia.dirtyReleaseWarning") }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="releaseModalVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          v-if="isStagesDirty || isBindingsDirty"
          :loading="releaseBusy"
          data-test="pipeline-release-save-and-confirm"
          @click="submitCreateRelease(true)"
        >
          {{ t("rules.ia.saveAndReleaseAction") }}
        </ElButton>
        <ElButton
          type="primary"
          :loading="releaseBusy"
          data-test="pipeline-release-confirm"
          @click="submitCreateRelease(false)"
        >
          {{ t("rules.ia.confirmCreate") }}
        </ElButton>
      </template>
    </ElDialog>

    <!-- Submit Approval Modal -->
    <ElDialog
      v-model="approveModalVisible"
      :title="t('rules.pipeline.submitApprovalAction')"
      width="440px"
      :close-on-click-modal="false"
      data-test="pipeline-submit-approval-dialog"
    >
      <p class="sl-card__description">
        {{ t("rules.ia.submitApprovalModalDesc", { version: approveTargetVersion }) }}
      </p>
      <template #footer>
        <ElButton @click="approveModalVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="approveBusy"
          data-test="pipeline-submit-approval-confirm"
          @click="confirmSubmitApproval"
        >
          {{ t("rules.ia.confirmSubmit") }}
        </ElButton>
      </template>
    </ElDialog>

    <!-- Rollback Modal -->
    <ElDialog
      v-model="rollbackModalVisible"
      :title="t('rules.ia.rollbackPipelineTitle')"
      width="460px"
      :close-on-click-modal="false"
      data-test="pipeline-rollback-dialog"
    >
      <label class="sl-field">
        <span class="sl-field__label">{{ t("rules.ia.rollbackReasonLabel") }}</span>
        <ElInput v-model="rollbackReason" type="textarea" :rows="3" :placeholder="t('rules.ia.rollbackReasonPlaceholder')" />
      </label>
      <template #footer>
        <ElButton @click="rollbackModalVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton type="danger" :loading="rollbackBusy" @click="confirmRollback">
          {{ t("rules.ia.confirmRollback") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.stage-card {
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface-raised);
}
.stage-card__body {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}
.stage-summary-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  border: none;
  background: transparent;
  padding: 0;
  color: inherit;
  cursor: pointer;
}
.sl-between {
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.sl-wrap {
  flex-wrap: wrap;
  gap: 8px;
}
.sl-grid--2 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.sl-grid--3 {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
@media (max-width: 960px) {
  .sl-grid--2,
  .sl-grid--3 {
    grid-template-columns: 1fr;
  }
}
</style>
