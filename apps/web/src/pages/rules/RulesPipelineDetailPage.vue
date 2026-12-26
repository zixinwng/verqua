<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElInput,
  ElInputNumber,
  ElMessage,
  ElOption,
  ElSelect,
  ElSwitch,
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
  type PipelineStageDefinition,
  type PipelineStageKind,
  type PipelineTunableSpec,
  type PipelineVersion,
  type RuleItem,
  type RuleSet,
  type RuleType,
} from "../../api/client";
import PipelineSwimlane, { type HookRuleCountSummary } from "../../components/rules/PipelineSwimlane.vue";
import { useProjectStore } from "../../stores/project";
import AdvancedJsonDisclosure from "../../ui-kit/AdvancedJsonDisclosure.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import FormSection from "../../ui-kit/FormSection.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { BreadcrumbItem, StatusTone } from "../../ui-kit/types";
import { formatTime } from "../../utils/format";
import {
  analyzePipelineWarnings,
  createSmartStageDefault,
  groupStagesIntoColumns,
} from "../../utils/pipelineSwimlane";

const { t, te } = useI18n();
const route = useRoute();
const router = useRouter();
const projectStore = useProjectStore();

const HOOKS = ["pre_recall", "post_recall", "score_adjust", "finalize"] as const;
const FUSION_STRATEGIES = ["rrf", "weighted", "max_score"] as const;
const FEATURE_FIELD_PRESETS = ["price", "brand", "category", "shop_id", "sales", "rating"] as const;

interface TunableDraft {
  key: string;
  type: "number" | "boolean" | "string";
  defaultValue: string;
  defaultBool: boolean;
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
  parallelGroup: string;
  failurePolicy: "" | "required" | "fail_open";
  timeoutMs: string;
  maxCandidates: string;
  // Structured per-kind parameters (serialized into stage.config)
  scoreScale: string;
  rrfK: string;
  fusionWeights: Record<string, string>;
  topN: string;
  featureFields: string[];
  adSlots: number[];
  adMaxAds: string;
  tunables: TunableDraft[];
  extraConfigText: string;
}

let nextStageUid = 1;

const profileId = computed(() => String(route.params.id ?? ""));
const activeTab = ref<"stages" | "versions">("stages");
const loading = ref(false);
const loadError = ref("");
const saving = ref(false);
const actionError = ref("");

const profile = ref<PipelineProfile | null>(null);
const catalog = ref<PipelineCatalogResponse | null>(null);
const versions = ref<PipelineVersion[]>([]);
const mainRuleset = ref<RuleSet | null>(null);
const mainRules = ref<RuleItem[]>([]);
const mainRulesLoading = ref(false);

const editName = ref("");
const editDescription = ref("");
const editBudgetRankWindow = ref("");
const editBudgetCacheTtl = ref("");
const editBudgetMaxDeepOffset = ref("");
const stages = ref<StageDraft[]>([]);
const selectedUid = ref<number | null>(null);
const newAdSlot = ref<number>(1);

const savedStagesSignature = ref("");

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
  { label: t("ux.rules.pipelines.title"), to: "/rules/pipelines" },
  { label: profile.value?.name ?? t("rules.pipeline.detailTitle") },
]);

const STRUCTURED_CONFIG_KEYS = new Set([
  "score_scale",
  "rrf_k",
  "weights",
  "top_n",
  "feature_fields",
  "slots",
  "max_ads",
]);

function stagesSignature(): string {
  return JSON.stringify({
    name: editName.value,
    description: editDescription.value,
    budgetRankWindow: editBudgetRankWindow.value,
    budgetCacheTtl: editBudgetCacheTtl.value,
    budgetMaxDeepOffset: editBudgetMaxDeepOffset.value,
    stages: stages.value.map((s) => ({
      stageId: s.stageId,
      kind: s.kind,
      provider: s.provider,
      hook: s.hook,
      parallelGroup: s.parallelGroup,
      failurePolicy: s.failurePolicy,
      timeoutMs: s.timeoutMs,
      maxCandidates: s.maxCandidates,
      scoreScale: s.scoreScale,
      rrfK: s.rrfK,
      fusionWeights: s.fusionWeights,
      topN: s.topN,
      featureFields: s.featureFields,
      adSlots: s.adSlots,
      adMaxAds: s.adMaxAds,
      tunables: s.tunables,
      extraConfigText: s.extraConfigText,
    })),
  });
}

const isStagesDirty = computed(
  () => Boolean(savedStagesSignature.value) && stagesSignature() !== savedStagesSignature.value,
);

function providerOptionsForKind(kind: PipelineStageKind): string[] {
  if (kind === "fusion") return [...FUSION_STRATEGIES];
  const slot = catalog.value?.provider_slots?.find((s) => s.kind === kind);
  const base = slot ? [...(slot.builtin ?? []), ...(slot.external ?? [])] : [];
  if (kind === "recall" && !base.includes("adapter_broad")) {
    base.push("adapter_broad");
  }
  const registered = (catalog.value?.registered_endpoints ?? [])
    .filter((ep) => ep.stage_kind === kind)
    .map((ep) => ep.slug);
  return [...new Set([...base, ...registered])];
}

function firstExternalProvider(kind: "rerank" | "ad_mix"): string | undefined {
  const registered = (catalog.value?.registered_endpoints ?? []).find(
    (ep) => ep.stage_kind === kind && ep.status === "active",
  );
  if (registered) return registered.slug;
  const slot = catalog.value?.provider_slots?.find((s) => s.kind === kind);
  return slot?.external?.[0];
}

function providerOptionLabel(name: string): string {
  const registered = catalog.value?.registered_endpoints?.find((ep) => ep.slug === name);
  if (registered) {
    const health = registered.last_health_status ? ` · ${registered.last_health_status}` : "";
    return `${registered.name} (${name}${health})`;
  }
  const key = `rules.pipeline.providers.${name}`;
  return te(key) ? `${t(key)} (${name})` : name;
}

function toTunableDrafts(specs?: Record<string, PipelineTunableSpec>): TunableDraft[] {
  return Object.entries(specs ?? {}).map(([key, spec]) => ({
    key,
    type: spec.type,
    defaultValue: String(spec.default),
    defaultBool: spec.type === "boolean" ? Boolean(spec.default) : false,
    min: spec.min === undefined ? "" : String(spec.min),
    max: spec.max === undefined ? "" : String(spec.max),
    enumText: Array.isArray(spec.enum) ? spec.enum.join(", ") : "",
  }));
}

function toStageDraft(stage: PipelineStageDefinition): StageDraft {
  const cfg = stage.config ?? {};
  const extraEntries = Object.entries(cfg).filter(([key]) => !STRUCTURED_CONFIG_KEYS.has(key));
  const rawWeights =
    cfg.weights && typeof cfg.weights === "object" && !Array.isArray(cfg.weights)
      ? (cfg.weights as Record<string, unknown>)
      : {};
  const fusionWeights: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawWeights)) {
    if (typeof v === "number" && Number.isFinite(v)) fusionWeights[k] = String(v);
  }
  const rawSlots = Array.isArray(cfg.slots)
    ? cfg.slots.filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n > 0)
    : [];
  const rawFeatures = Array.isArray(cfg.feature_fields)
    ? cfg.feature_fields.filter((f): f is string => typeof f === "string" && f.trim() !== "")
    : [];
  return {
    uid: nextStageUid++,
    stageId: stage.stage_id,
    kind: stage.kind,
    provider:
      stage.provider ??
      (stage.kind === "fusion" ? "rrf" : ""),
    hook: stage.hook ?? (stage.kind === "rule_hook" ? "pre_recall" : ""),
    parallelGroup: stage.parallel_group ?? "",
    failurePolicy: stage.failure_policy ?? "",
    timeoutMs: stage.timeout_ms === undefined ? "" : String(stage.timeout_ms),
    maxCandidates: stage.max_candidates === undefined ? "" : String(stage.max_candidates),
    scoreScale:
      typeof cfg.score_scale === "number" && Number.isFinite(cfg.score_scale)
        ? String(cfg.score_scale)
        : "",
    rrfK:
      typeof cfg.rrf_k === "number" && Number.isFinite(cfg.rrf_k)
        ? String(cfg.rrf_k)
        : stage.kind === "fusion"
          ? "60"
          : "",
    fusionWeights,
    topN:
      typeof cfg.top_n === "number" && Number.isFinite(cfg.top_n)
        ? String(cfg.top_n)
        : "",
    featureFields: rawFeatures,
    adSlots: rawSlots.length > 0 ? rawSlots : stage.kind === "ad_mix" ? [2, 5] : [],
    adMaxAds:
      typeof cfg.max_ads === "number" && Number.isFinite(cfg.max_ads)
        ? String(cfg.max_ads)
        : stage.kind === "ad_mix"
          ? "2"
          : "",
    tunables: toTunableDrafts(stage.tunables),
    extraConfigText:
      extraEntries.length > 0 ? JSON.stringify(Object.fromEntries(extraEntries), null, 2) : "",
  };
}

function draftToDefinition(draft: StageDraft): PipelineStageDefinition {
  const def: PipelineStageDefinition = {
    stage_id: draft.stageId.trim(),
    kind: draft.kind,
  };
  if (draft.kind === "rule_hook") {
    def.hook = draft.hook || "pre_recall";
    if (draft.failurePolicy) def.failure_policy = draft.failurePolicy;
    return def;
  }
  if (draft.kind === "fusion") {
    def.provider = draft.provider || "rrf";
  } else {
    def.provider = draft.provider.trim();
  }
  if (draft.kind === "recall" && draft.parallelGroup.trim()) {
    def.parallel_group = draft.parallelGroup.trim();
  }
  if (draft.failurePolicy && draft.kind !== "fusion") {
    def.failure_policy = draft.failurePolicy;
  }
  if (draft.timeoutMs.trim() !== "" && draft.kind !== "fusion") {
    const num = Number(draft.timeoutMs);
    if (Number.isFinite(num) && num > 0) def.timeout_ms = num;
  }
  if (draft.maxCandidates.trim() !== "") {
    const num = Number(draft.maxCandidates);
    if (Number.isInteger(num) && num > 0) def.max_candidates = num;
  }
  if (draft.tunables.length > 0) {
    const tunables: Record<string, PipelineTunableSpec> = {};
    for (const row of draft.tunables) {
      const key = row.key.trim();
      if (!key) continue;
      if (row.type === "number") {
        const val = Number(row.defaultValue);
        if (!Number.isFinite(val)) continue;
        const spec: PipelineTunableSpec = { type: "number", default: val };
        if (row.min.trim() !== "" && Number.isFinite(Number(row.min))) spec.min = Number(row.min);
        if (row.max.trim() !== "" && Number.isFinite(Number(row.max))) spec.max = Number(row.max);
        tunables[key] = spec;
      } else if (row.type === "boolean") {
        tunables[key] = { type: "boolean", default: row.defaultBool };
      } else {
        const enumVals = row.enumText.split(",").map((x) => x.trim()).filter(Boolean);
        tunables[key] = {
          type: "string",
          default: row.defaultValue,
          ...(enumVals.length > 0 ? { enum: enumVals } : {}),
        };
      }
    }
    if (Object.keys(tunables).length > 0) def.tunables = tunables;
  }

  const config: Record<string, unknown> = {};
  if (draft.kind === "recall" && draft.provider === "adapter_broad" && draft.scoreScale.trim() !== "") {
    const scale = Number(draft.scoreScale);
    if (Number.isFinite(scale) && scale > 0) config.score_scale = scale;
  }
  if (draft.kind === "fusion") {
    if ((draft.provider || "rrf") === "rrf" && draft.rrfK.trim() !== "") {
      const k = Number(draft.rrfK);
      if (Number.isFinite(k) && k > 0) config.rrf_k = k;
    }
    const weights: Record<string, number> = {};
    for (const [k, v] of Object.entries(draft.fusionWeights)) {
      const num = Number(v);
      if (k.trim() && v.trim() !== "" && Number.isFinite(num) && num >= 0) {
        weights[k.trim()] = num;
      }
    }
    if (Object.keys(weights).length > 0) config.weights = weights;
  }
  if (draft.kind === "rank" || draft.kind === "rerank") {
    if (draft.topN.trim() !== "") {
      const topN = Number(draft.topN);
      if (Number.isInteger(topN) && topN > 0) config.top_n = topN;
    }
    if (draft.featureFields.length > 0) {
      config.feature_fields = [...draft.featureFields];
    }
  }
  if (draft.kind === "ad_mix") {
    if (draft.adSlots.length > 0) config.slots = [...draft.adSlots];
    if (draft.adMaxAds.trim() !== "") {
      const maxAds = Number(draft.adMaxAds);
      if (Number.isInteger(maxAds) && maxAds >= 0) config.max_ads = maxAds;
    }
  }
  if (draft.extraConfigText.trim() !== "") {
    try {
      const parsed = JSON.parse(draft.extraConfigText) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        Object.assign(config, parsed as Record<string, unknown>);
      }
    } catch {
      // Validated during saveDraft
    }
  }
  if (Object.keys(config).length > 0) def.config = config;
  return def;
}

const previewDefinitions = computed<PipelineStageDefinition[]>(() =>
  stages.value.map(draftToDefinition),
);

const selectedIndex = computed(() =>
  selectedUid.value === null
    ? -1
    : stages.value.findIndex((s) => s.uid === selectedUid.value),
);

const selectedStage = computed<StageDraft | null>(() =>
  selectedIndex.value >= 0 ? stages.value[selectedIndex.value]! : null,
);

const hookMap = computed<Record<string, string>>(
  () => (catalog.value?.rule_hook_for_type ?? {}) as Record<RuleType, string>,
);

const hookRuleTypesMap = computed<Record<string, string[]>>(() => {
  const out: Record<string, string[]> = {};
  for (const h of catalog.value?.hooks ?? []) {
    out[h.hook] = [...h.rule_types];
  }
  if (Object.keys(out).length === 0) {
    out.pre_recall = ["rewrite", "synonym"];
    out.post_recall = ["block", "fallback"];
    out.score_adjust = ["boost", "bury"];
    out.finalize = ["pin"];
  }
  return out;
});

const rulesByHook = computed(() => {
  const map: Record<string, RuleItem[]> = {};
  for (const hook of HOOKS) map[hook] = [];
  for (const rule of mainRules.value) {
    const typeStr = String(rule.type);
    const hook = hookMap.value[typeStr] ?? (typeStr === "filter" ? "post_recall" : "");
    if (!hook) continue;
    if (!map[hook]) map[hook] = [];
    map[hook]!.push(rule);
  }
  return map;
});

const hookRuleCounts = computed<Record<string, HookRuleCountSummary>>(() => {
  const out: Record<string, HookRuleCountSummary> = {};
  for (const hook of HOOKS) {
    const count = (rulesByHook.value[hook] ?? []).length;
    if (count > 0) out[hook] = { main: count, overlay: 0, total: count };
  }
  return out;
});

const requiredHooksFromMain = computed<string[]>(() =>
  HOOKS.filter((hook) => (rulesByHook.value[hook] ?? []).length > 0),
);

const pipelineWarnings = computed(() =>
  analyzePipelineWarnings(previewDefinitions.value, requiredHooksFromMain.value),
);

const upstreamRecallIdsForSelectedFusion = computed<string[]>(() => {
  const idx = selectedIndex.value;
  if (idx <= 0 || selectedStage.value?.kind !== "fusion") return [];
  const ids: string[] = [];
  let j = idx - 1;
  const targetGroup = stages.value[j]?.kind === "recall" ? stages.value[j]!.parallelGroup : "";
  while (j >= 0 && stages.value[j]!.kind === "recall") {
    if (targetGroup && stages.value[j]!.parallelGroup !== targetGroup) break;
    ids.unshift(stages.value[j]!.stageId);
    j -= 1;
  }
  return ids;
});

function hydrateEditor(p: PipelineProfile) {
  editName.value = p.name;
  editDescription.value = p.description ?? "";
  const rawBudget = (p.draft.budget ?? {}) as Record<string, unknown>;
  editBudgetRankWindow.value =
    typeof rawBudget.rank_window_size === "number" ? String(rawBudget.rank_window_size) : "";
  editBudgetCacheTtl.value =
    typeof rawBudget.session_cache_ttl_sec === "number"
      ? String(rawBudget.session_cache_ttl_sec)
      : "";
  editBudgetMaxDeepOffset.value =
    typeof rawBudget.max_deep_page_offset === "number"
      ? String(rawBudget.max_deep_page_offset)
      : "";
  stages.value = p.draft.stages.map(toStageDraft);
  selectedUid.value = stages.value[0]?.uid ?? null;
  savedStagesSignature.value = stagesSignature();
}

async function loadAll() {
  if (!profileId.value) return;
  loading.value = true;
  loadError.value = "";
  try {
    const [p, cat, vs, rsList] = await Promise.all([
      rulesApi.getPipelineProfile(profileId.value),
      rulesApi.getPipelineCatalog(
        projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
      ),
      rulesApi.listPipelineVersions(profileId.value),
      rulesApi.listRulesets(
        projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
      ),
    ]);
    profile.value = p;
    catalog.value = cat;
    versions.value = vs;
    hydrateEditor(p);

    const activeMain =
      rsList.find((rs) => rs.kind === "main" && Boolean(rs.active_ruleset_version)) ??
      rsList.find((rs) => Boolean(rs.active_ruleset_version)) ??
      null;
    mainRuleset.value = activeMain;
    if (activeMain) {
      mainRulesLoading.value = true;
      try {
        mainRules.value = await rulesApi.listRules(activeMain.id);
      } catch {
        mainRules.value = [];
      } finally {
        mainRulesLoading.value = false;
      }
    } else {
      mainRules.value = [];
    }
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

function handleSelectStage(stageId: string) {
  const found = stages.value.find((s) => s.stageId === stageId);
  if (found) selectedUid.value = found.uid;
}

function handleInsertStage(payload: {
  afterIndex: number;
  kind: PipelineStageKind;
  hook?: string;
}) {
  const existingIds = stages.value.map((s) => s.stageId);
  const smart = createSmartStageDefault(payload.kind, existingIds, {
    ...(payload.hook ? { hook: payload.hook } : {}),
    ...(payload.kind === "rerank" || payload.kind === "ad_mix"
      ? { firstExternalProvider: firstExternalProvider(payload.kind) }
      : {}),
  });
  const draft = toStageDraft(smart);
  const insertAt = Math.min(Math.max(payload.afterIndex + 1, 0), stages.value.length);
  stages.value.splice(insertAt, 0, draft);
  selectedUid.value = draft.uid;
}

function handleAddParallelRecall(payload: {
  columnIndex: number;
  parallelGroup: string | null;
  lastStageIndex: number;
}) {
  const columns = groupStagesIntoColumns(previewDefinitions.value);
  const col = columns[payload.columnIndex];
  const groupName = payload.parallelGroup || "main_recall";
  if (col) {
    for (const entry of col.stages) {
      const target = stages.value[entry.index];
      if (target && !target.parallelGroup) {
        target.parallelGroup = groupName;
      }
    }
  }
  const existingIds = stages.value.map((s) => s.stageId);
  const secondary = createSmartStageDefault("recall", existingIds, {
    parallelGroup: groupName,
    provider: "adapter_broad",
    isSecondaryRecall: true,
  });
  const secDraft = toStageDraft(secondary);
  const insertAt = Math.min(payload.lastStageIndex + 1, stages.value.length);
  stages.value.splice(insertAt, 0, secDraft);

  // Auto-add downstream RRF fusion if none immediately follows.
  const afterBranch = stages.value[insertAt + 1];
  if (!afterBranch || afterBranch.kind !== "fusion") {
    const fusionDef = createSmartStageDefault(
      "fusion",
      stages.value.map((s) => s.stageId),
    );
    const fusionDraft = toStageDraft(fusionDef);
    stages.value.splice(insertAt + 1, 0, fusionDraft);
    ElMessage.info(
      t("ux.rules.swimlane.autoAddedFusionNotice", { stage: fusionDraft.stageId }),
    );
  }
  selectedUid.value = secDraft.uid;
}

function handleMoveStage(payload: {
  index: number;
  direction: "left" | "right" | "up" | "down";
}) {
  const { index, direction } = payload;
  if (direction === "up" || direction === "down") {
    const target = index + (direction === "up" ? -1 : 1);
    if (target < 0 || target >= stages.value.length) return;
    if (
      stages.value[target]!.parallelGroup !== stages.value[index]!.parallelGroup
    ) {
      return;
    }
    const [moved] = stages.value.splice(index, 1);
    if (moved) stages.value.splice(target, 0, moved);
    return;
  }
  const columns = groupStagesIntoColumns(previewDefinitions.value);
  const colIdx = columns.findIndex((col) => col.stages.some((entry) => entry.index === index));
  if (colIdx < 0) return;
  const targetColIdx = colIdx + (direction === "left" ? -1 : 1);
  if (targetColIdx < 0 || targetColIdx >= columns.length) return;
  const currentCol = columns[colIdx]!;
  const targetCol = columns[targetColIdx]!;
  // Jump over entire contiguous parallel_group columns without splitting them.
  const startIdx = currentCol.stages[0]!.index;
  const count = currentCol.stages.length;
  const movedSlice = stages.value.splice(startIdx, count);
  if (direction === "left") {
    stages.value.splice(targetCol.stages[0]!.index, 0, ...movedSlice);
  } else {
    const insertAt = targetCol.stages[targetCol.stages.length - 1]!.index + 1 - count;
    stages.value.splice(insertAt, 0, ...movedSlice);
  }
}

function cleanupOrphanParallelGroups() {
  const counts = new Map<string, number>();
  for (const s of stages.value) {
    const group = s.kind === "recall" ? s.parallelGroup.trim() : "";
    if (!group) continue;
    counts.set(group, (counts.get(group) ?? 0) + 1);
  }
  for (const s of stages.value) {
    if (s.kind === "recall" && s.parallelGroup.trim()) {
      const count = counts.get(s.parallelGroup.trim()) ?? 0;
      if (count < 2) {
        s.parallelGroup = "";
      }
    }
  }
}

function handleRemoveStage(index: number) {
  const removed = stages.value[index];
  stages.value.splice(index, 1);
  cleanupOrphanParallelGroups();
  if (removed && selectedUid.value === removed.uid) {
    selectedUid.value = stages.value[Math.max(0, index - 1)]?.uid ?? null;
  }
}

function detachFromParallelGroup(stage: StageDraft) {
  stage.parallelGroup = "";
  cleanupOrphanParallelGroups();
}

function addAdSlot(stage: StageDraft) {
  const val = Math.trunc(Number(newAdSlot.value));
  if (!Number.isInteger(val) || val <= 0) return;
  if (!stage.adSlots.includes(val)) {
    stage.adSlots = [...stage.adSlots, val].sort((a, b) => a - b);
  }
}

function removeAdSlot(stage: StageDraft, slot: number) {
  stage.adSlots = stage.adSlots.filter((s) => s !== slot);
}

interface TunablePreset {
  key: string;
  labelKey: string;
  spec: PipelineTunableSpec;
}

function tunablePresetsForStage(stage: StageDraft): TunablePreset[] {
  if (stage.kind === "fusion") {
    return [
      {
        key: "rrf_k",
        labelKey: "ux.rules.inspector.presetRrfK",
        spec: { type: "number", default: Number(stage.rrfK) || 60, min: 10, max: 200 },
      },
    ];
  }
  if (stage.kind === "rank" || stage.kind === "rerank") {
    return [
      {
        key: "top_n",
        labelKey: "ux.rules.inspector.presetTopN",
        spec: { type: "number", default: Number(stage.topN) || 30, min: 1, max: 100 },
      },
      {
        key: "blend_weight",
        labelKey: "ux.rules.inspector.presetBlendWeight",
        spec: { type: "number", default: 0.6, min: 0, max: 1 },
      },
    ];
  }
  if (stage.kind === "ad_mix") {
    return [
      {
        key: "max_ads",
        labelKey: "ux.rules.inspector.presetMaxAds",
        spec: { type: "number", default: Number(stage.adMaxAds) || 2, min: 0, max: 6 },
      },
    ];
  }
  if (stage.kind === "recall" && stage.provider === "adapter_broad") {
    return [
      {
        key: "score_scale",
        labelKey: "ux.rules.inspector.presetScoreScale",
        spec: { type: "number", default: Number(stage.scoreScale) || 0.85, min: 0.1, max: 1.5 },
      },
    ];
  }
  return [];
}

function hasTunable(stage: StageDraft, key: string): boolean {
  return stage.tunables.some((tItem) => tItem.key === key);
}

function toggleTunablePreset(stage: StageDraft, preset: TunablePreset) {
  const existingIdx = stage.tunables.findIndex((tItem) => tItem.key === preset.key);
  if (existingIdx >= 0) {
    stage.tunables.splice(existingIdx, 1);
    return;
  }
  stage.tunables.push({
    key: preset.key,
    type: preset.spec.type,
    defaultValue: String(preset.spec.default),
    defaultBool: false,
    min: preset.spec.min !== undefined ? String(preset.spec.min) : "",
    max: preset.spec.max !== undefined ? String(preset.spec.max) : "",
    enumText: "",
  });
}

function addTunable(stage: StageDraft) {
  stage.tunables.push({
    key: "",
    type: "number",
    defaultValue: "",
    defaultBool: false,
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
    if (s.kind === "rule_hook" && !s.hook) {
      return { ok: false, message: t("rules.pipeline.validation.hookRequired", { index: i + 1 }) };
    }
    if (s.kind !== "rule_hook" && s.kind !== "fusion" && !s.provider.trim()) {
      return { ok: false, message: t("rules.pipeline.validation.providerRequired", { index: i + 1 }) };
    }
    if (s.kind !== "rule_hook" && s.kind !== "fusion" && s.timeoutMs.trim() !== "") {
      const num = Number(s.timeoutMs);
      if (!Number.isFinite(num) || num <= 0) {
        return { ok: false, message: t("rules.pipeline.validation.timeoutInvalid", { index: i + 1 }) };
      }
    }
    if (s.kind !== "rule_hook" && s.maxCandidates.trim() !== "") {
      const num = Number(s.maxCandidates);
      if (!Number.isInteger(num) || num <= 0) {
        return { ok: false, message: t("rules.pipeline.validation.maxCandidatesInvalid", { index: i + 1 }) };
      }
    }
    if (s.kind !== "rule_hook") {
      for (const row of s.tunables) {
        if (!row.key.trim()) {
          return { ok: false, message: t("rules.pipeline.validation.tunableInvalid", { index: i + 1 }) };
        }
        if (row.type === "number" && !Number.isFinite(Number(row.defaultValue))) {
          return { ok: false, message: t("rules.pipeline.validation.tunableInvalid", { index: i + 1 }) };
        }
      }
      if (s.extraConfigText.trim() !== "") {
        try {
          const parsed = JSON.parse(s.extraConfigText) as unknown;
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return { ok: false, message: t("rules.pipeline.validation.configInvalid", { index: i + 1 }) };
          }
        } catch {
          return { ok: false, message: t("rules.pipeline.validation.configInvalid", { index: i + 1 }) };
        }
      }
    }
    out.push(draftToDefinition(s));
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
  if (typeof profile.value.draft.budget?.timeout_ms === "number") {
    budget.timeout_ms = profile.value.draft.budget.timeout_ms;
  }
  if (typeof profile.value.draft.budget?.max_candidates === "number") {
    budget.max_candidates = profile.value.draft.budget.max_candidates;
  }
  if (editBudgetRankWindow.value.trim() !== "") {
    budget.rank_window_size = Number(editBudgetRankWindow.value);
  }
  if (editBudgetCacheTtl.value.trim() !== "") {
    budget.session_cache_ttl_sec = Number(editBudgetCacheTtl.value);
  }
  if (editBudgetMaxDeepOffset.value.trim() !== "") {
    budget.max_deep_page_offset = Number(editBudgetMaxDeepOffset.value);
  }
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

async function submitCreateRelease(saveFirst = false) {
  if (!profile.value) return;
  releaseBusy.value = true;
  actionError.value = "";
  try {
    if (saveFirst && isStagesDirty.value && !(await saveDraft())) return;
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
  return te(key) ? t(key) : kind;
}

function hookLabel(hook: string): string {
  const key = `rules.hooks.${hook}`;
  return te(key) ? t(key) : hook;
}

function ruleTypeLabel(type: string): string {
  const key = `rules.ruleTypes.${type}`;
  return te(key) ? t(key) : type;
}

function defaultFailureLabel(kind: PipelineStageKind): string {
  if (kind === "recall" || kind === "rule_hook") {
    return t("ux.rules.inspector.failureDefaultRequired");
  }
  return t("ux.rules.inspector.failureDefaultFailOpen");
}
</script>

<template>
  <div class="sl-stack" data-test="rules-pipeline-detail-page">
    <PageHeader
      :eyebrow="t('nav.top.governance')"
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
        <!-- Tab 1: Swimlane Orchestration & Structured Stage Inspector -->
        <ElTabPane :label="t('rules.pipeline.tabStages')" name="stages">
          <div class="sl-stack">
            <div class="sl-form-grid sl-form-grid--two">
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
            <div class="sl-form-grid sl-form-grid--three">
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rules.pipeline.budgetRankWindow") }}</span>
                <ElInput
                  v-model="editBudgetRankWindow"
                  type="number"
                  placeholder="200"
                  data-test="pipeline-budget-rank-window"
                />
              </label>
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rules.pipeline.budgetCacheTtl") }}</span>
                <ElInput
                  v-model="editBudgetCacheTtl"
                  type="number"
                  placeholder="180"
                  data-test="pipeline-budget-cache-ttl"
                />
              </label>
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rules.pipeline.budgetMaxDeepOffset") }}</span>
                <ElInput
                  v-model="editBudgetMaxDeepOffset"
                  type="number"
                  placeholder="5000"
                  data-test="pipeline-budget-max-deep-offset"
                />
              </label>
            </div>

            <div class="sl-inline sl-between">
              <h3 class="sl-card__title">{{ t("rules.pipeline.editorStagesTitle") }}</h3>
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

            <!-- Zero-dependency GitHub Actions-style Swimlane -->
            <PipelineSwimlane
              :stages="previewDefinitions"
              :selected-stage-id="selectedStage?.stageId ?? null"
              :hook-rule-counts="hookRuleCounts"
              :warnings="pipelineWarnings"
              mode="edit"
              @select="handleSelectStage"
              @insert="handleInsertStage"
              @add-parallel-recall="handleAddParallelRecall"
              @move="handleMoveStage"
              @remove="handleRemoveStage"
            />

            <!-- Context-sensitive Structured Stage Inspector -->
            <section
              class="inspector-panel sl-stack"
              data-test="pipeline-stage-inspector"
            >
              <div class="sl-inline sl-between">
                <div class="sl-inline sl-wrap">
                  <h4 class="sl-card__title">{{ t("ux.rules.inspector.title") }}</h4>
                  <template v-if="selectedStage">
                    <StatusBadge :label="kindLabel(selectedStage.kind)" tone="accent" />
                    <code class="sl-mono">{{ selectedStage.stageId }}</code>
                  </template>
                </div>
              </div>

              <p v-if="!selectedStage" class="sl-field__hint">
                {{ t("ux.rules.inspector.emptySelection") }}
              </p>

              <template v-else>
                <FormSection :title="t('ux.rules.inspector.sectionBasic')">
                  <div class="sl-form-grid sl-form-grid--three">
                    <label class="sl-field">
                      <span class="sl-field__label">{{ t("rules.pipeline.fieldStageId") }}</span>
                      <ElInput
                        v-model="selectedStage.stageId"
                        :data-test="`pipeline-editor-stage-id-${selectedIndex}`"
                      />
                      <span class="sl-field__hint">{{ t("ux.rules.inspector.stageIdHint") }}</span>
                    </label>

                    <label v-if="selectedStage.kind === 'rule_hook'" class="sl-field">
                      <span class="sl-field__label">{{ t("rules.pipeline.fieldHook") }}</span>
                      <ElSelect
                        :placeholder="t('common.ph.hook')"
                        v-model="selectedStage.hook"
                        style="width: 100%"
                        :data-test="`pipeline-editor-stage-hook-${selectedIndex}`"
                      >
                        <ElOption
                          v-for="hook in HOOKS"
                          :key="hook"
                          :label="hookLabel(hook)"
                          :value="hook"
                        />
                      </ElSelect>
                      <span class="sl-field__hint">
                        {{
                          t("ux.rules.inspector.hookRuleTypesHint", {
                            types: (hookRuleTypesMap[selectedStage.hook] ?? [])
                              .map((rt) => ruleTypeLabel(rt))
                              .join(" / "),
                          })
                        }}
                      </span>
                    </label>

                    <label v-else-if="selectedStage.kind === 'fusion'" class="sl-field">
                      <span class="sl-field__label">{{ t("ux.rules.inspector.fusionStrategyLabel") }}</span>
                      <ElSelect
                        :placeholder="t('common.ph.provider')"
                        v-model="selectedStage.provider"
                        style="width: 100%"
                        :data-test="`pipeline-editor-stage-provider-${selectedIndex}`"
                      >
                        <ElOption
                          v-for="strategy in FUSION_STRATEGIES"
                          :key="strategy"
                          :label="providerOptionLabel(strategy)"
                          :value="strategy"
                        />
                      </ElSelect>
                    </label>

                    <label v-else class="sl-field">
                      <span class="sl-field__label">{{ t("rules.pipeline.fieldProvider") }}</span>
                      <ElSelect
                        :placeholder="t('common.ph.provider')"
                        v-model="selectedStage.provider"
                        filterable
                        allow-create
                        default-first-option
                        style="width: 100%"
                        :data-test="`pipeline-editor-stage-provider-${selectedIndex}`"
                      >
                        <ElOption
                          v-for="prov in providerOptionsForKind(selectedStage.kind)"
                          :key="prov"
                          :label="providerOptionLabel(prov)"
                          :value="prov"
                        />
                      </ElSelect>
                    </label>

                    <label v-if="selectedStage.kind !== 'fusion'" class="sl-field">
                      <span class="sl-field__label">{{ t("rules.pipeline.fieldFailurePolicy") }}</span>
                      <ElSelect :placeholder="t('common.ph.failurePolicy')" :empty-values="[undefined, null]" v-model="selectedStage.failurePolicy" style="width: 100%">
                        <ElOption :label="defaultFailureLabel(selectedStage.kind)" value="" />
                        <ElOption :label="t('rules.pipeline.failureRequired')" value="required" />
                        <ElOption :label="t('rules.pipeline.failureFailOpen')" value="fail_open" />
                      </ElSelect>
                    </label>
                  </div>

                  <div
                    v-if="selectedStage.kind === 'recall' && selectedStage.parallelGroup"
                    class="sl-inline sl-wrap"
                    style="margin-top: 8px"
                  >
                    <span class="sl-field__label">{{ t("ux.rules.inspector.parallelGroupLabel") }}:</span>
                    <StatusBadge :label="selectedStage.parallelGroup" tone="accent" />
                    <span class="sl-field__hint">{{ t("ux.rules.inspector.parallelGroupHint") }}</span>
                    <ElButton size="small" link @click="detachFromParallelGroup(selectedStage)">
                      {{ t("ux.rules.inspector.detachParallel") }}
                    </ElButton>
                  </div>
                </FormSection>

                <!-- rule_hook: show active Main rules preview, HIDE execution/tunables/config -->
                <FormSection
                  v-if="selectedStage.kind === 'rule_hook'"
                  :title="t('ux.rules.inspector.sectionMatchedRules')"
                  data-test="inspector-hook-rules-section"
                >
                  <p v-if="mainRulesLoading" class="sl-field__hint">
                    {{ t("ux.rules.inspector.hookRulesLoading") }}
                  </p>
                  <p
                    v-else-if="(rulesByHook[selectedStage.hook] ?? []).length === 0"
                    class="sl-field__hint"
                  >
                    {{ t("ux.rules.inspector.hookRulesEmpty") }}
                  </p>
                  <div v-else class="sl-stack">
                    <div
                      v-for="rule in rulesByHook[selectedStage.hook] ?? []"
                      :key="rule.id"
                      class="sl-inline sl-wrap"
                    >
                      <StatusBadge :label="ruleTypeLabel(String(rule.type))" tone="info" />
                      <code class="sl-mono">{{ rule.match.pattern }}</code>
                      <span class="sl-field__hint">p={{ rule.priority }}</span>
                    </div>
                  </div>
                </FormSection>

                <!-- Non-hook stages: structured execution limits, params, tunables, advanced JSON -->
                <template v-else>
                  <FormSection :title="t('ux.rules.inspector.sectionExecution')">
                    <div class="sl-form-grid sl-form-grid--two">
                      <label v-if="selectedStage.kind !== 'fusion'" class="sl-field">
                        <span class="sl-field__label">{{ t("rules.pipeline.fieldTimeout") }}</span>
                        <ElInput
                          v-model="selectedStage.timeoutMs"
                          type="number"
                          :placeholder="
                            selectedStage.kind === 'recall'
                              ? t('ux.rules.inspector.timeoutPlaceholderRecall')
                              : t('ux.rules.inspector.timeoutPlaceholderOther')
                          "
                        />
                      </label>
                      <label v-if="selectedStage.kind !== 'ad_mix'" class="sl-field">
                        <span class="sl-field__label">{{ t("rules.pipeline.fieldMaxCandidates") }}</span>
                        <ElInput
                          v-model="selectedStage.maxCandidates"
                          type="number"
                          :placeholder="t('ux.rules.inspector.maxCandidatesPlaceholder')"
                        />
                      </label>
                    </div>
                  </FormSection>

                  <!-- Structured params per stage kind -->
                  <FormSection
                    v-if="
                      selectedStage.kind === 'fusion' ||
                      selectedStage.kind === 'rank' ||
                      selectedStage.kind === 'rerank' ||
                      selectedStage.kind === 'ad_mix' ||
                      (selectedStage.kind === 'recall' && selectedStage.provider === 'adapter_broad')
                    "
                    :title="t('ux.rules.inspector.sectionParams')"
                  >
                    <!-- adapter_broad -->
                    <div
                      v-if="selectedStage.kind === 'recall' && selectedStage.provider === 'adapter_broad'"
                      class="sl-field"
                    >
                      <span class="sl-field__label">{{ t("ux.rules.inspector.broadScoreScaleLabel") }}</span>
                      <ElInput
                        v-model="selectedStage.scoreScale"
                        type="number"
                        placeholder="0.85"
                        style="max-width: 220px"
                      />
                      <span class="sl-field__hint">{{ t("ux.rules.inspector.broadScoreScaleHint") }}</span>
                    </div>

                    <!-- fusion -->
                    <div v-else-if="selectedStage.kind === 'fusion'" class="sl-stack">
                      <label
                        v-if="(selectedStage.provider || 'rrf') === 'rrf'"
                        class="sl-field"
                      >
                        <span class="sl-field__label">{{ t("ux.rules.inspector.fusionRrfKLabel") }}</span>
                        <ElInput
                          v-model="selectedStage.rrfK"
                          type="number"
                          placeholder="60"
                          style="max-width: 220px"
                          data-test="inspector-fusion-rrf-k"
                        />
                        <span class="sl-field__hint">{{ t("ux.rules.inspector.fusionRrfKHint") }}</span>
                      </label>
                      <div class="sl-stack">
                        <span class="sl-field__label">{{ t("ux.rules.inspector.fusionWeightsTitle") }}</span>
                        <p
                          v-if="upstreamRecallIdsForSelectedFusion.length === 0"
                          class="sl-field__hint"
                        >
                          {{ t("ux.rules.inspector.fusionWeightsEmpty") }}
                        </p>
                        <div
                          v-for="branchId in upstreamRecallIdsForSelectedFusion"
                          :key="branchId"
                          class="sl-inline sl-wrap"
                        >
                          <code class="sl-mono" style="min-width: 140px">{{ branchId }}</code>
                          <ElInput
                            :model-value="selectedStage.fusionWeights[branchId] ?? '1'"
                            type="number"
                            style="width: 140px"
                            @update:model-value="(val: string) => (selectedStage!.fusionWeights[branchId] = val)"
                          />
                        </div>
                      </div>
                    </div>

                    <!-- rank / rerank -->
                    <div
                      v-else-if="selectedStage.kind === 'rank' || selectedStage.kind === 'rerank'"
                      class="sl-form-grid sl-form-grid--two"
                    >
                      <label class="sl-field">
                        <span class="sl-field__label">{{ t("ux.rules.inspector.rankTopNLabel") }}</span>
                        <ElInput
                          v-model="selectedStage.topN"
                          type="number"
                          placeholder="30"
                        />
                      </label>
                      <label class="sl-field">
                        <span class="sl-field__label">{{ t("ux.rules.inspector.rankFeatureFieldsLabel") }}</span>
                        <ElSelect
                          v-model="selectedStage.featureFields"
                          multiple
                          filterable
                          allow-create
                          default-first-option
                          style="width: 100%"
                          :placeholder="t('ux.rules.inspector.rankFeatureFieldsPlaceholder')"
                        >
                          <ElOption
                            v-for="field in FEATURE_FIELD_PRESETS"
                            :key="field"
                            :label="field"
                            :value="field"
                          />
                        </ElSelect>
                      </label>
                    </div>

                    <!-- ad_mix -->
                    <div v-else-if="selectedStage.kind === 'ad_mix'" class="sl-stack">
                      <label class="sl-field">
                        <span class="sl-field__label">{{ t("ux.rules.inspector.adMaxAdsLabel") }}</span>
                        <ElInput
                          v-model="selectedStage.adMaxAds"
                          type="number"
                          placeholder="2"
                          style="max-width: 220px"
                          data-test="inspector-ad-max-ads"
                        />
                      </label>
                      <div class="sl-field">
                        <span class="sl-field__label">{{ t("ux.rules.inspector.adSlotsLabel") }}</span>
                        <div class="sl-inline sl-wrap">
                          <span
                            v-for="slot in selectedStage.adSlots"
                            :key="slot"
                            class="slot-chip sl-mono"
                          >
                            #{{ slot }}
                            <button
                              type="button"
                              class="slot-chip__remove"
                              @click="removeAdSlot(selectedStage, slot)"
                            >
                              ×
                            </button>
                          </span>
                          <ElInputNumber
                            v-model="newAdSlot"
                            :min="1"
                            :max="100"
                            size="small"
                            controls-position="right"
                            style="width: 100px"
                          />
                          <ElButton size="small" @click="addAdSlot(selectedStage)">
                            {{ t("ux.rules.inspector.adSlotsAdd") }}
                          </ElButton>
                        </div>
                        <span class="sl-field__hint">{{ t("ux.rules.inspector.adSlotsHint") }}</span>
                      </div>
                    </div>
                  </FormSection>

                  <!-- Tunables with one-click presets & type-aware controls -->
                  <FormSection :title="t('ux.rules.inspector.sectionTunables')">
                    <div
                      v-if="tunablePresetsForStage(selectedStage).length > 0"
                      class="sl-inline sl-wrap"
                    >
                      <span class="sl-field__hint">{{ t("ux.rules.inspector.tunablePresetsLabel") }}</span>
                      <ElButton
                        v-for="preset in tunablePresetsForStage(selectedStage)"
                        :key="preset.key"
                        size="small"
                        :type="hasTunable(selectedStage, preset.key) ? 'primary' : 'default'"
                        :plain="hasTunable(selectedStage, preset.key)"
                        :data-test="`inspector-preset-${preset.key}`"
                        @click="toggleTunablePreset(selectedStage, preset)"
                      >
                        {{ t(preset.labelKey) }}
                      </ElButton>
                    </div>

                    <div class="sl-stack">
                      <div
                        v-for="(tunable, tIdx) in selectedStage.tunables"
                        :key="tIdx"
                        class="sl-inline sl-wrap tunable-row"
                      >
                        <ElInput
                          v-model="tunable.key"
                          style="width: 150px"
                          :placeholder="t('rules.pipeline.tunableKeyPlaceholder')"
                        />
                        <ElSelect :placeholder="t('common.ph.tunableType')" v-model="tunable.type" style="width: 110px">
                          <ElOption :label="t('rules.ia.tunableTypeNumber')" value="number" />
                          <ElOption :label="t('rules.ia.tunableTypeBoolean')" value="boolean" />
                          <ElOption :label="t('rules.ia.tunableTypeString')" value="string" />
                        </ElSelect>

                        <ElSwitch
                          v-if="tunable.type === 'boolean'"
                          v-model="tunable.defaultBool"
                          :active-text="t('ux.rules.inspector.tunableBoolTrue')"
                          :inactive-text="t('ux.rules.inspector.tunableBoolFalse')"
                        />
                        <template v-else-if="tunable.type === 'number'">
                          <ElInput
                            v-model="tunable.defaultValue"
                            type="number"
                            style="width: 110px"
                            :placeholder="t('rules.pipeline.tunableDefaultPlaceholder')"
                          />
                          <ElInput
                            v-model="tunable.min"
                            type="number"
                            style="width: 90px"
                            :placeholder="t('ux.rules.inspector.tunableMinLabel')"
                          />
                          <ElInput
                            v-model="tunable.max"
                            type="number"
                            style="width: 90px"
                            :placeholder="t('ux.rules.inspector.tunableMaxLabel')"
                          />
                        </template>
                        <template v-else>
                          <ElInput
                            v-model="tunable.defaultValue"
                            style="width: 130px"
                            :placeholder="t('rules.pipeline.tunableDefaultPlaceholder')"
                          />
                          <ElInput
                            v-model="tunable.enumText"
                            style="width: 180px"
                            :placeholder="t('ux.rules.inspector.tunableEnumPlaceholder')"
                          />
                        </template>

                        <ElButton size="small" type="danger" link @click="removeTunable(selectedStage, tIdx)">
                          ×
                        </ElButton>
                      </div>
                      <div>
                        <ElButton size="small" @click="addTunable(selectedStage)">
                          {{ t("rules.pipeline.addTunableAction") }}
                        </ElButton>
                      </div>
                    </div>
                  </FormSection>

                  <!-- Collapsed raw JSON extra config -->
                  <AdvancedJsonDisclosure :title="t('ux.rules.inspector.advancedJsonTitle')">
                    <ElInput
                      v-model="selectedStage.extraConfigText"
                      type="textarea"
                      :rows="3"
                    />
                  </AdvancedJsonDisclosure>
                </template>
              </template>
            </section>
          </div>
        </ElTabPane>

        <!-- Tab 2: Versions & Releases -->
        <ElTabPane :label="t('rules.pipeline.tabVersions')" name="versions">
          <div class="sl-stack" data-test="pipeline-versions">
            <div class="sl-inline sl-between">
              <p class="sl-card__description">{{ t("rules.ia.versionsGovernanceHint") }}</p>
              <ElButton link @click="router.push('/rules/releases')">
                {{ t("rules.pipeline.goApprovalsAction") }} →
              </ElButton>
            </div>
            <ElTable :data="versions" row-key="pipeline_version" :empty-text="t('rules.pipeline.versionsEmpty')">
              <ElTableColumn :label="t('rules.ia.versionLabel')" width="220">
                <template #default="{ row }">
                  <code>{{ row.pipeline_version }}</code>
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('rules.ia.statusLabel')" width="130">
                <template #default="{ row }">
                  <StatusBadge :label="versionStatusLabel(row.status)" :tone="versionStatusTone(row.status)" />
                </template>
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
      align-center
      :close-on-click-modal="false"
      data-test="pipeline-release-dialog"
    >
      <div class="sl-stack">
        <p class="sl-card__description">
          {{ t("rules.ia.createReleaseModalDesc", { count: mainRuleset ? 1 : 0 }) }}
        </p>
        <p
          v-if="isStagesDirty"
          class="sl-banner sl-banner--warning"
          data-test="pipeline-release-dirty-warning"
        >
          {{ t("rules.ia.dirtyReleaseWarning") }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="releaseModalVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          v-if="isStagesDirty"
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
      align-center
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
      align-center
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
.inspector-panel {
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md, 8px);
  background: var(--surface-raised);
}

.slot-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  background: var(--surface);
  font-size: 12px;
}

.slot-chip__remove {
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  padding: 0 2px;
}

.slot-chip__remove:hover {
  color: var(--danger-on-tint);
}

.tunable-row {
  align-items: center;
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

@media (max-width: 960px) {
  .sl-form-grid--two,
  .sl-form-grid--three {
    grid-template-columns: 1fr;
  }
}
</style>
