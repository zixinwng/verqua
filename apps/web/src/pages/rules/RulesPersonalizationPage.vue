<script setup lang="ts">
import {
  ElAlert,
  ElButton,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  ElInputNumber,
  ElMessage,
  ElOption,
  ElRadioButton,
  ElRadioGroup,
  ElSelect,
  ElSlider,
  ElSwitch,
  ElTabPane,
  ElTable,
  ElTableColumn,
  ElTabs,
  ElTag,
} from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  personaEvalApi,
  personalizationApi,
  rulesApi,
  type PersonalizationConfigV1,
  type PersonalizationMode,
  type PersonalizationPresetName,
  type EvalPersonaDto,
  type PipelineProfile,
  type ProfileMergeMode,
  type ProfileProviderBody,
  type ProfileProviderDto,
  type PersonalizationProfileMode,
  type UserProfileStatsDto,
} from "../../api/client";
import { useProjectStore } from "../../stores/project";
import EmptyState from "../../ui-kit/EmptyState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";

const { t } = useI18n();
const projectStore = useProjectStore();
const projectId = computed(() => projectStore.activeProjectId ?? "");

const activeTab = ref<"access" | "personas" | "profiles">("access");
const loading = ref(false);
const saving = ref(false);
const loadError = ref("");

const form = reactive({
  mode: "off" as PersonalizationMode,
  profileMergeMode: "merge" as ProfileMergeMode,
  activeProviderId: "" as string,
  builtinEnabled: true,
  builtinFallback: true,
  blendWeight: 0.2,
  minBaseScoreRatio: 0.6,
  maxRankBoost: 6,
  exactIntentGuard: true,
  exactIntentFactor: 0.2,
  categoryWeight: 0.35,
  brandWeight: 0.35,
  priceBandWeight: 0.15,
  sessionIntentWeight: 0.15,
  purchasedDemoteWeight: 0,
  ttlDays: 30,
});

const LOCAL_PRESETS: Record<PersonalizationPresetName, Partial<PersonalizationConfigV1>> = {
  conservative: {
    blend_weight: 0.2,
    min_base_score_ratio: 0.6,
    max_rank_boost: 6,
    exact_intent_guard: true,
    exact_intent_factor: 0.2,
  },
  balanced: {
    blend_weight: 0.35,
    min_base_score_ratio: 0.55,
    max_rank_boost: 10,
    exact_intent_guard: true,
    exact_intent_factor: 0.25,
  },
  exploratory: {
    blend_weight: 0.5,
    min_base_score_ratio: 0.55,
    max_rank_boost: 12,
    exact_intent_guard: true,
    exact_intent_factor: 0.3,
  },
};

function applySettingsToForm(item: { mode?: PersonalizationMode; profile_merge_mode?: ProfileMergeMode; active_provider_id?: string | null; builtin_enabled?: boolean; ttl_days?: number; config?: Partial<PersonalizationConfigV1> } | null | undefined) {
  if (!item) return;
  if (item.mode) form.mode = item.mode;
  if (item.profile_merge_mode) form.profileMergeMode = item.profile_merge_mode;
  form.activeProviderId = item.active_provider_id ?? "";
  if (typeof item.builtin_enabled === "boolean") form.builtinEnabled = item.builtin_enabled;
  if (typeof item.ttl_days === "number") form.ttlDays = item.ttl_days;
  const c = item.config ?? {};
  form.builtinFallback = c.builtin_fallback ?? true;
  form.blendWeight = c.blend_weight ?? 0.2;
  form.minBaseScoreRatio = c.min_base_score_ratio ?? 0.6;
  form.maxRankBoost = c.max_rank_boost ?? 10;
  form.exactIntentGuard = c.exact_intent_guard ?? true;
  form.exactIntentFactor = c.exact_intent_factor ?? 0.25;
  form.categoryWeight = c.category_weight ?? 0.35;
  form.brandWeight = c.brand_weight ?? 0.35;
  form.priceBandWeight = c.price_band_weight ?? 0.15;
  form.sessionIntentWeight = c.session_intent_weight ?? 0.15;
  form.purchasedDemoteWeight = c.purchased_demote_weight ?? 0;
}

function applyPreset(name: PersonalizationPresetName) {
  const preset = LOCAL_PRESETS[name];
  form.blendWeight = preset.blend_weight ?? form.blendWeight;
  form.minBaseScoreRatio = preset.min_base_score_ratio ?? form.minBaseScoreRatio;
  form.maxRankBoost = preset.max_rank_boost ?? form.maxRankBoost;
  form.exactIntentGuard = preset.exact_intent_guard ?? form.exactIntentGuard;
  form.exactIntentFactor = preset.exact_intent_factor ?? form.exactIntentFactor;
  ElMessage.success(t("personalization.presetApplied"));
}

function configPayload(): Partial<PersonalizationConfigV1> {
  return {
    mode: form.mode,
    blend_weight: form.blendWeight,
    min_base_score_ratio: form.minBaseScoreRatio,
    max_rank_boost: form.maxRankBoost,
    exact_intent_guard: form.exactIntentGuard,
    exact_intent_factor: form.exactIntentFactor,
    category_weight: form.categoryWeight,
    brand_weight: form.brandWeight,
    price_band_weight: form.priceBandWeight,
    session_intent_weight: form.sessionIntentWeight,
    purchased_demote_weight: form.purchasedDemoteWeight,
    profile_merge_mode: form.profileMergeMode,
    builtin_fallback: form.builtinFallback,
  };
}

async function saveSettings() {
  if (!projectId.value) return;
  saving.value = true;
  try {
    const res = await personalizationApi.updateSettings(projectId.value, {
      mode: form.mode,
      profile_merge_mode: form.profileMergeMode,
      active_provider_id: form.activeProviderId || null,
      builtin_enabled: form.builtinEnabled,
      ttl_days: form.ttlDays,
      config: configPayload(),
    });
    applySettingsToForm(res?.item);
    ElMessage.success(t("personalization.saveSuccess"));
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t("personalization.loadFailed"));
  } finally {
    saving.value = false;
  }
}

/* ------------------------------ Providers ------------------------------ */

const providers = ref<ProfileProviderDto[]>([]);
const providerDialogOpen = ref(false);
const editingProvider = ref<ProfileProviderDto | null>(null);
const providerSaving = ref(false);
const testingProviderId = ref("");
const providerForm = reactive<ProfileProviderBody & { name: string; mode: PersonalizationProfileMode; auth_header: string }>({
  name: "",
  mode: "external_http",
  endpoint_url: "",
  auth_header: "",
  timeout_ms: 40,
  cache_ttl_sec: 60,
  status: "active",
});

function openCreateProvider() {
  editingProvider.value = null;
  providerForm.name = "";
  providerForm.mode = "external_http";
  providerForm.endpoint_url = "";
  providerForm.auth_header = "";
  providerForm.timeout_ms = 40;
  providerForm.cache_ttl_sec = 60;
  providerForm.status = "active";
  providerDialogOpen.value = true;
}

function openEditProvider(row: ProfileProviderDto) {
  editingProvider.value = row;
  providerForm.name = row.name;
  providerForm.mode = row.mode;
  providerForm.endpoint_url = row.endpoint_url ?? "";
  providerForm.auth_header = "";
  providerForm.timeout_ms = row.timeout_ms;
  providerForm.cache_ttl_sec = row.cache_ttl_sec;
  providerForm.status = row.status;
  providerDialogOpen.value = true;
}

async function saveProvider() {
  if (!projectId.value || !providerForm.name.trim()) return;
  providerSaving.value = true;
  try {
    const payload: ProfileProviderBody = {
      name: providerForm.name.trim(),
      mode: providerForm.mode,
      endpoint_url: providerForm.endpoint_url?.trim() || null,
      timeout_ms: providerForm.timeout_ms,
      cache_ttl_sec: providerForm.cache_ttl_sec,
      status: providerForm.status,
    };
    if (providerForm.auth_header.trim()) payload.auth_header = providerForm.auth_header.trim();
    if (editingProvider.value) {
      await personalizationApi.updateProvider(projectId.value, editingProvider.value.id, payload);
      ElMessage.success(t("personalization.providerUpdateOk"));
    } else {
      await personalizationApi.createProvider(projectId.value, payload);
      ElMessage.success(t("personalization.providerCreateOk"));
    }
    providerDialogOpen.value = false;
    providers.value = await personalizationApi.listProviders(projectId.value);
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : String(err));
  } finally {
    providerSaving.value = false;
  }
}

async function testProvider(row: ProfileProviderDto) {
  if (!projectId.value) return;
  testingProviderId.value = row.id;
  try {
    const res = await personalizationApi.testProvider(projectId.value, row.id);
    if (res?.ok) {
      ElMessage.success(t("personalization.providerTestOk", { ms: res.latency_ms }));
    } else {
      ElMessage.warning(t("personalization.providerTestFail", { error: res?.error ?? res?.health_status ?? "" }));
    }
    providers.value = await personalizationApi.listProviders(projectId.value);
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : String(err));
  } finally {
    testingProviderId.value = "";
  }
}

const deleteTarget = ref<ProfileProviderDto | null>(null);
async function confirmDeleteProvider() {
  if (!projectId.value || !deleteTarget.value) return;
  try {
    await personalizationApi.deleteProvider(projectId.value, deleteTarget.value.id);
    ElMessage.success(t("personalization.providerDeleteOk"));
    providers.value = await personalizationApi.listProviders(projectId.value);
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : String(err));
  } finally {
    deleteTarget.value = null;
  }
}

/* ------------------------------ Persona Library ------------------------------ */

const personas = ref<EvalPersonaDto[]>([]);
const personaDialogOpen = ref(false);
const editingPersona = ref<EvalPersonaDto | null>(null);
const personaSaving = ref(false);
const generatingPersonas = ref(false);
const samplingPersonas = ref(false);
const sampleCohort = ref("");
const deletePersonaTarget = ref<EvalPersonaDto | null>(null);
const personaForm = reactive({
  name: "",
  description: "",
  cohort: "active",
  brandsText: "",
  categoriesText: "",
  priceMin: undefined as number | undefined,
  priceMax: undefined as number | undefined,
  priceMedian: undefined as number | undefined,
});

function parseListText(raw: string, weight = 1): Array<{ key: string; weight: number }> {
  return [...new Set(raw.split(/[,，\n]/u).map((s) => s.trim()).filter(Boolean))].map((key) => ({ key, weight }));
}

function joinKeys(list: Array<{ key: string; weight: number }> | undefined): string {
  return (list ?? []).map((x) => x.key).join(", ");
}

function openCreatePersonaDialog() {
  editingPersona.value = null;
  personaForm.name = "";
  personaForm.description = "";
  personaForm.cohort = "active";
  personaForm.brandsText = "";
  personaForm.categoriesText = "";
  personaForm.priceMin = undefined;
  personaForm.priceMax = undefined;
  personaForm.priceMedian = undefined;
  personaDialogOpen.value = true;
}

function openEditPersonaDialog(row: EvalPersonaDto) {
  editingPersona.value = row;
  personaForm.name = row.name;
  personaForm.description = row.description ?? "";
  personaForm.cohort = row.cohort || "active";
  personaForm.brandsText = joinKeys(row.profile?.preferred_brands);
  personaForm.categoriesText = joinKeys(row.profile?.preferred_categories);
  personaForm.priceMin = row.profile?.price_band?.min;
  personaForm.priceMax = row.profile?.price_band?.max;
  personaForm.priceMedian = row.profile?.price_band?.median;
  personaDialogOpen.value = true;
}

async function savePersonaForm() {
  if (!projectId.value || !personaForm.name.trim()) return;
  personaSaving.value = true;
  try {
    const preferredBrands = parseListText(personaForm.brandsText, 1);
    const preferredCategories = parseListText(personaForm.categoriesText, 0.8);
    const hasBand = personaForm.priceMin !== undefined || personaForm.priceMax !== undefined || personaForm.priceMedian !== undefined;
    const profile = {
      source: "request_inline" as const,
      preferred_brands: preferredBrands,
      preferred_categories: preferredCategories,
      tags: [],
      ...(hasBand
        ? {
            price_band: {
              ...(personaForm.priceMin !== undefined ? { min: personaForm.priceMin } : {}),
              ...(personaForm.priceMax !== undefined ? { max: personaForm.priceMax } : {}),
              ...(personaForm.priceMedian !== undefined ? { median: personaForm.priceMedian } : {}),
            },
          }
        : {}),
    };
    if (editingPersona.value) {
      await personaEvalApi.updatePersona(editingPersona.value.id, {
        name: personaForm.name.trim(),
        description: personaForm.description.trim() || null,
        cohort: personaForm.cohort,
        profile,
      });
      ElMessage.success(t("personalization.library.updateOk"));
    } else {
      await personaEvalApi.createPersona(projectId.value, {
        name: personaForm.name.trim(),
        description: personaForm.description.trim() || null,
        cohort: personaForm.cohort,
        profile,
        source: "manual",
      });
      ElMessage.success(t("personalization.library.createOk"));
    }
    personaDialogOpen.value = false;
    personas.value = await personaEvalApi.listPersonas(projectId.value);
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : String(err));
  } finally {
    personaSaving.value = false;
  }
}

async function generatePersonas() {
  if (!projectId.value) return;
  generatingPersonas.value = true;
  try {
    const res = await personaEvalApi.generatePersonas(projectId.value, 8);
    personas.value = await personaEvalApi.listPersonas(projectId.value);
    ElMessage.success(t("personalization.library.generateOk", { count: res?.items?.length ?? personas.value.length }));
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : String(err));
  } finally {
    generatingPersonas.value = false;
  }
}

async function samplePersonasFromTelemetry() {
  if (!projectId.value) return;
  samplingPersonas.value = true;
  try {
    const res = await personaEvalApi.samplePersonas(projectId.value, {
      limit: 6,
      ...(sampleCohort.value ? { cohort: sampleCohort.value } : {}),
    });
    personas.value = await personaEvalApi.listPersonas(projectId.value);
    const count = res?.count ?? res?.items?.length ?? 0;
    if (count > 0) ElMessage.success(t("personalization.library.sampleOk", { count }));
    else ElMessage.info(t("personalization.library.sampleEmpty"));
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : String(err));
  } finally {
    samplingPersonas.value = false;
  }
}

async function confirmDeletePersona() {
  if (!projectId.value || !deletePersonaTarget.value) return;
  try {
    await personaEvalApi.deletePersona(deletePersonaTarget.value.id);
    personas.value = await personaEvalApi.listPersonas(projectId.value);
    ElMessage.success(t("personalization.library.deleteOk"));
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : String(err));
  } finally {
    deletePersonaTarget.value = null;
  }
}

function personaPrefSummary(row: EvalPersonaDto): string {
  const brands = (row.profile?.preferred_brands ?? []).slice(0, 3).map((b) => b.key).join(", ");
  const cats = (row.profile?.preferred_categories ?? []).slice(0, 2).map((c) => c.key).join(", ");
  return [brands, cats].filter(Boolean).join(" · ") || t("personalization.emptyValue");
}

function personaSourceLabel(source: EvalPersonaDto["source"]): string {
  if (source === "ai_generated") return t("personalization.library.sourceAi");
  if (source === "telemetry_sampled") return t("personalization.library.sourceSampled");
  return t("personalization.library.sourceManual");
}

/* ------------------------------ Apply to draft ------------------------------ */

const applyDialogOpen = ref(false);
const applyProfileId = ref("");
const applyingDraft = ref(false);
const pipelineProfiles = ref<PipelineProfile[]>([]);

async function openApplyDialog() {
  applyProfileId.value = "";
  applyDialogOpen.value = true;
  if (!projectId.value) return;
  try {
    pipelineProfiles.value = await rulesApi.listPipelineProfiles({ project_id: projectId.value });
    applyProfileId.value = pipelineProfiles.value[0]?.id ?? "";
  } catch {
    pipelineProfiles.value = [];
  }
}

async function confirmApplyToPipeline() {
  if (!projectId.value || !applyProfileId.value) return;
  applyingDraft.value = true;
  try {
    await personalizationApi.applyToPipeline(projectId.value, {
      profile_id: applyProfileId.value,
      mode: form.mode,
      config: configPayload(),
    });
    ElMessage.success(t("personalization.applySuccess"));
    applyDialogOpen.value = false;
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : String(err));
  } finally {
    applyingDraft.value = false;
  }
}

/* ------------------------------ Profile stats ------------------------------ */

const stats = ref<UserProfileStatsDto | null>(null);
const statsLoading = ref(false);
const cleanupDialogOpen = ref(false);
const cleaningUp = ref(false);

async function loadStats() {
  if (!projectId.value) return;
  statsLoading.value = true;
  try {
    stats.value = await personalizationApi.getProfileStats(projectId.value);
  } catch {
    stats.value = null;
  } finally {
    statsLoading.value = false;
  }
}

async function confirmCleanup() {
  if (!projectId.value) return;
  cleaningUp.value = true;
  try {
    const res = await personalizationApi.cleanupProfiles(projectId.value, form.ttlDays);
    ElMessage.success(t("personalization.statCleanupOk", { count: res?.deleted ?? 0 }));
    cleanupDialogOpen.value = false;
    await loadStats();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : String(err));
  } finally {
    cleaningUp.value = false;
  }
}

function formatRatio(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return t("personalization.emptyValue");
  return `${(value * 100).toFixed(1)}%`;
}

function providerModeLabel(mode: PersonalizationProfileMode): string {
  if (mode === "telemetry_builtin") return t("personalization.providerModeBuiltin");
  if (mode === "request_inline") return t("personalization.providerModeInline");
  return t("personalization.providerModeExternal");
}

function healthTone(status: string | null): StatusTone {
  if (status === "healthy") return "success";
  if (status === "unhealthy") return "danger";
  return "neutral";
}

async function loadAll() {
  if (!projectId.value) return;
  loading.value = true;
  loadError.value = "";
  try {
    const [settingsRes, providerList, pipelines] = await Promise.all([
      personalizationApi.getSettings(projectId.value),
      personalizationApi.listProviders(projectId.value),
      rulesApi.listPipelineProfiles({ project_id: projectId.value }).catch(() => [] as PipelineProfile[]),
    ]);
    personas.value = await personaEvalApi.listPersonas(projectId.value).catch(() => []);
    applySettingsToForm(settingsRes?.item);
    providers.value = Array.isArray(providerList) ? providerList : [];
    pipelineProfiles.value = Array.isArray(pipelines) ? pipelines : [];
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : t("personalization.loadFailed");
  } finally {
    loading.value = false;
  }
}

watch(projectId, () => {
  void loadAll();
  if (activeTab.value === "profiles") void loadStats();
});
watch(activeTab, (tab) => {
  if (tab === "profiles" && stats.value === null) void loadStats();
});
onMounted(() => {
  void loadAll();
});
</script>

<template>
  <div class="pers-page" data-test="personalization-page">
    <PageHeader
      :eyebrow="t('nav.top.governance')"
      :title="t('nav.sidebar.rules.personalization')"
      :subtitle="t('personalization.subtitle')"
    >
      <template #actions>
        <ElButton data-test="apply-draft-open-btn" :disabled="!projectId" @click="openApplyDialog">
          {{ t("personalization.applyToDraft") }}
        </ElButton>
      </template>
    </PageHeader>

    <ElAlert
      v-if="loadError"
      :title="loadError"
      type="error"
      :closable="false"
      show-icon
      class="pers-alert"
      data-test="personalization-load-error"
    />

    <ElTabs v-model="activeTab" class="pers-tabs" data-test="personalization-tabs">
      <ElTabPane :label="t('personalization.tabs.access')" name="access">
        <section class="pers-panel" aria-labelledby="pers-mode-heading">
          <div class="pers-panel__head">
            <h2 id="pers-mode-heading" class="pers-panel__title">{{ t("personalization.sectionMode") }}</h2>
            <ElButton type="primary" :loading="saving" data-test="save-settings-btn" @click="saveSettings">
              {{ t("personalization.saveSettings") }}
            </ElButton>
          </div>

          <div class="pers-field-block">
            <span class="pers-label">{{ t("personalization.modeLabel") }}</span>
            <ElRadioGroup v-model="form.mode" data-test="personalization-mode-radio">
              <ElRadioButton value="off">{{ t("personalization.modeOff") }}</ElRadioButton>
              <ElRadioButton value="builtin_lightweight">{{ t("personalization.modeBuiltin") }}</ElRadioButton>
              <ElRadioButton value="external_model">{{ t("personalization.modeExternal") }}</ElRadioButton>
              <ElRadioButton value="hybrid">{{ t("personalization.modeHybrid") }}</ElRadioButton>
            </ElRadioGroup>
          </div>

          <div class="pers-field-block">
            <div class="pers-field-inline">
              <span class="pers-label">{{ t("personalization.presetLabel") }}</span>
              <span class="pers-hint">{{ t("personalization.applyPresetHint") }}</span>
            </div>
            <div class="pers-preset-row">
              <ElButton data-test="preset-conservative" @click="applyPreset('conservative')">
                {{ t("personalization.presetConservative") }}
              </ElButton>
              <ElButton data-test="preset-balanced" @click="applyPreset('balanced')">
                {{ t("personalization.presetBalanced") }}
              </ElButton>
              <ElButton data-test="preset-exploratory" @click="applyPreset('exploratory')">
                {{ t("personalization.presetExploratory") }}
              </ElButton>
            </div>
          </div>
        </section>

        <section class="pers-panel" aria-labelledby="pers-guard-heading">
          <h2 id="pers-guard-heading" class="pers-panel__title">{{ t("personalization.sectionGuard") }}</h2>
          <div class="pers-slider-grid">
            <div class="pers-slider-item">
              <div class="pers-field-inline">
                <span class="pers-label">{{ t("personalization.blendWeightLabel") }}</span>
                <span class="pers-value" data-test="blend-weight-value">{{ form.blendWeight }}</span>
              </div>
              <ElSlider
                v-model="form.blendWeight"
                :min="0"
                :max="1"
                :step="0.05"
                data-test="blend-weight-slider"
              />
              <p class="pers-hint">{{ t("personalization.blendWeightHint") }}</p>
            </div>
            <div class="pers-slider-item">
              <div class="pers-field-inline">
                <span class="pers-label">{{ t("personalization.minRatioLabel") }}</span>
                <span class="pers-value" data-test="min-ratio-value">{{ form.minBaseScoreRatio }}</span>
              </div>
              <ElSlider
                v-model="form.minBaseScoreRatio"
                :min="0"
                :max="1"
                :step="0.05"
                data-test="min-ratio-slider"
              />
              <p class="pers-hint">{{ t("personalization.minRatioHint") }}</p>
            </div>
            <div class="pers-slider-item">
              <div class="pers-field-inline">
                <span class="pers-label">{{ t("personalization.maxBoostLabel") }}</span>
                <span class="pers-value">{{ form.maxRankBoost }}</span>
              </div>
              <ElSlider
                v-model="form.maxRankBoost"
                :min="0"
                :max="50"
                :step="1"
                data-test="max-boost-slider"
              />
              <p class="pers-hint">{{ t("personalization.maxBoostHint") }}</p>
            </div>
          </div>
          <div class="pers-switch-grid">
            <div class="pers-switch-item">
              <span class="pers-label">{{ t("personalization.exactGuardLabel") }}</span>
              <ElSwitch v-model="form.exactIntentGuard" data-test="exact-guard-switch" />
            </div>
            <div class="pers-switch-item">
              <span class="pers-label">{{ t("personalization.exactFactorLabel") }}</span>
              <ElInputNumber
                v-model="form.exactIntentFactor"
                :min="0"
                :max="1"
                :step="0.05"
                controls-position="right"
                data-test="exact-factor-input"
              />
            </div>
            <div class="pers-switch-item">
              <span class="pers-label">{{ t("personalization.mergeModeLabel") }}</span>
              <ElRadioGroup v-model="form.profileMergeMode" data-test="merge-mode-radio">
                <ElRadioButton value="merge">{{ t("personalization.mergeModeMerge") }}</ElRadioButton>
                <ElRadioButton value="override">{{ t("personalization.mergeModeOverride") }}</ElRadioButton>
              </ElRadioGroup>
            </div>
            <div class="pers-switch-item">
              <span class="pers-label">{{ t("personalization.builtinEnabledLabel") }}</span>
              <ElSwitch v-model="form.builtinEnabled" data-test="builtin-enabled-switch" />
            </div>
            <div class="pers-switch-item">
              <span class="pers-label">{{ t("personalization.builtinFallbackLabel") }}</span>
              <ElSwitch v-model="form.builtinFallback" data-test="builtin-fallback-switch" />
            </div>
          </div>
        </section>

        <section class="pers-panel" aria-labelledby="pers-affinity-heading">
          <h2 id="pers-affinity-heading" class="pers-panel__title">{{ t("personalization.sectionAffinity") }}</h2>
          <div class="pers-slider-grid pers-slider-grid--four">
            <div class="pers-slider-item">
              <span class="pers-label">{{ t("personalization.categoryWeightLabel") }} ({{ form.categoryWeight.toFixed(2) }})</span>
              <ElSlider v-model="form.categoryWeight" :min="0" :max="1" :step="0.05" data-test="cat-weight-slider" />
            </div>
            <div class="pers-slider-item">
              <span class="pers-label">{{ t("personalization.brandWeightLabel") }} ({{ form.brandWeight.toFixed(2) }})</span>
              <ElSlider v-model="form.brandWeight" :min="0" :max="1" :step="0.05" data-test="brand-weight-slider" />
            </div>
            <div class="pers-slider-item">
              <span class="pers-label">{{ t("personalization.priceWeightLabel") }} ({{ form.priceBandWeight.toFixed(2) }})</span>
              <ElSlider v-model="form.priceBandWeight" :min="0" :max="1" :step="0.05" data-test="price-weight-slider" />
            </div>
            <div class="pers-slider-item">
              <span class="pers-label">{{ t("personalization.sessionWeightLabel") }} ({{ form.sessionIntentWeight.toFixed(2) }})</span>
              <ElSlider v-model="form.sessionIntentWeight" :min="0" :max="1" :step="0.05" data-test="session-weight-slider" />
            </div>
          </div>
          <div class="pers-field-inline pers-purchased-row">
            <span class="pers-label">{{ t("personalization.purchasedDemoteLabel") }}</span>
            <ElSlider v-model="form.purchasedDemoteWeight" :min="0" :max="1" :step="0.05" class="pers-inline-slider" data-test="purchased-slider" />
          </div>
        </section>

        <section class="pers-panel" aria-labelledby="pers-providers-heading">
          <div class="pers-panel__head">
            <h2 id="pers-providers-heading" class="pers-panel__title">{{ t("personalization.sectionProviders") }}</h2>
            <ElButton type="primary" plain data-test="add-provider-btn" @click="openCreateProvider">
              {{ t("personalization.addProvider") }}
            </ElButton>
          </div>

          <div class="pers-field-block">
            <span class="pers-label">{{ t("personalization.activeProviderLabel") }}</span>
            <ElSelect
              v-model="form.activeProviderId"
              clearable
              :placeholder="t('personalization.activeProviderNone')"
              class="pers-select"
              data-test="active-provider-select"
            >
              <ElOption :label="t('personalization.activeProviderNone')" value="" />
              <ElOption
                v-for="provider in providers"
                :key="provider.id"
                :label="provider.name"
                :value="provider.id"
              />
            </ElSelect>
          </div>

          <ElTable v-if="providers.length > 0" :data="providers" data-test="providers-table">
            <ElTableColumn prop="name" :label="t('personalization.colName')" min-width="160" />
            <ElTableColumn :label="t('personalization.colType')" min-width="160">
              <template #default="{ row }">{{ providerModeLabel((row as ProfileProviderDto).mode) }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('personalization.colEndpoint')" min-width="220">
              <template #default="{ row }">{{ (row as ProfileProviderDto).endpoint_url || t("personalization.emptyValue") }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('personalization.colTimeout')" min-width="140">
              <template #default="{ row }">
                {{ (row as ProfileProviderDto).timeout_ms }}ms / {{ (row as ProfileProviderDto).cache_ttl_sec }}s
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('personalization.colHealth')" min-width="130">
              <template #default="{ row }">
                <StatusBadge
                  :label="(row as ProfileProviderDto).last_health_status || t('personalization.emptyValue')"
                  :tone="healthTone((row as ProfileProviderDto).last_health_status)"
                />
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('personalization.colActions')" width="280" fixed="right">
              <template #default="{ row }">
                <div class="sl-table-actions">
                  <ElButton
                    size="small"
                    :loading="testingProviderId === (row as ProfileProviderDto).id"
                    :data-test="`test-provider-${(row as ProfileProviderDto).id}`"
                    @click="testProvider(row as ProfileProviderDto)"
                  >
                    {{ t("personalization.providerTest") }}
                  </ElButton>
                  <ElButton
                    size="small"
                    :data-test="`edit-provider-${(row as ProfileProviderDto).id}`"
                    @click="openEditProvider(row as ProfileProviderDto)"
                  >
                    {{ t("personalization.editAction") }}
                  </ElButton>
                  <ElButton
                    size="small"
                    type="danger"
                    plain
                    :data-test="`delete-provider-${(row as ProfileProviderDto).id}`"
                    @click="deleteTarget = row as ProfileProviderDto"
                  >
                    {{ t("personalization.deleteAction") }}
                  </ElButton>
                </div>
              </template>
            </ElTableColumn>
          </ElTable>
          <EmptyState
            v-else
            :title="t('personalization.providersEmpty')"
            test-id="providers-empty"
          />
        </section>
      </ElTabPane>

      <ElTabPane :label="t('personalization.tabs.personas')" name="personas">
        <section class="pers-panel" data-test="persona-library-panel">
          <div class="pers-panel__head">
            <h2 class="pers-panel__title">{{ t("personalization.library.title") }}</h2>
            <div class="sl-inline sl-wrap">
              <ElButton type="primary" :loading="generatingPersonas" data-test="generate-personas-btn" @click="generatePersonas">
                {{ t("personalization.library.generateAi") }}
              </ElButton>
              <ElSelect
                v-model="sampleCohort"
                clearable
                :placeholder="t('personalization.library.sampleCohortAll')"
                class="pers-select"
                data-test="sample-cohort-select"
              >
                <ElOption :label="t('personalization.library.sampleCohortAll')" value="" />
                <ElOption :label="t('personalization.library.cohortCold')" value="cold_start" />
                <ElOption :label="t('personalization.library.cohortWarm')" value="warm" />
                <ElOption :label="t('personalization.library.cohortActive')" value="active" />
              </ElSelect>
              <ElButton :loading="samplingPersonas" data-test="sample-personas-btn" @click="samplePersonasFromTelemetry">
                {{ t("personalization.library.sampleTelemetry") }}
              </ElButton>
              <ElButton data-test="new-persona-btn" @click="openCreatePersonaDialog">
                {{ t("personalization.library.newPersona") }}
              </ElButton>
            </div>
          </div>

          <ElTable v-if="personas.length > 0" :data="personas" data-test="personas-table">
            <ElTableColumn prop="name" :label="t('personalization.library.nameLabel')" min-width="160" />
            <ElTableColumn :label="t('personalization.library.cohortLabel')" width="120">
              <template #default="{ row }">{{ (row as EvalPersonaDto).cohort }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('personalization.library.sourceLabel')" width="130">
              <template #default="{ row }">
                <ElTag size="small" effect="plain">{{ personaSourceLabel((row as EvalPersonaDto).source) }}</ElTag>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('personalization.library.prefSummaryLabel')" min-width="220">
              <template #default="{ row }">{{ personaPrefSummary(row as EvalPersonaDto) }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('personalization.library.actionsLabel')" width="170" fixed="right">
              <template #default="{ row }">
                <div class="sl-table-actions">
                  <ElButton size="small" :data-test="`edit-persona-${(row as EvalPersonaDto).id}`" @click="openEditPersonaDialog(row as EvalPersonaDto)">
                    {{ t("personalization.library.editBtn") }}
                  </ElButton>
                  <ElButton size="small" type="danger" plain :data-test="`delete-persona-${(row as EvalPersonaDto).id}`" @click="deletePersonaTarget = row as EvalPersonaDto">
                    {{ t("personalization.library.deleteBtn") }}
                  </ElButton>
                </div>
              </template>
            </ElTableColumn>
          </ElTable>
          <EmptyState v-else :title="t('personalization.library.emptyText')" test-id="personas-empty" />
        </section>
      </ElTabPane>

      <ElTabPane :label="t('personalization.tabs.profiles')" name="profiles">
        <section class="pers-panel" aria-labelledby="pers-stats-heading">
          <div class="pers-panel__head">
            <h2 id="pers-stats-heading" class="pers-panel__title">{{ t("personalization.tabs.profiles") }}</h2>
            <ElButton :loading="statsLoading" data-test="refresh-stats-btn" @click="loadStats">
              {{ t("personalization.statsRefresh") }}
            </ElButton>
          </div>

          <EmptyState
            v-if="stats && !stats.known"
            :title="t('personalization.statsKnownFalse')"
            test-id="profile-stats-empty"
          />

          <div v-else class="pers-stat-grid" data-test="profile-stats-grid">
            <div class="pers-stat-tile">
              <span class="pers-hint">{{ t("personalization.statTotal") }}</span>
              <strong class="pers-stat-value" data-test="stat-total">{{ stats?.total_profiles ?? 0 }}</strong>
            </div>
            <div class="pers-stat-tile">
              <span class="pers-hint">{{ t("personalization.statCoverage") }}</span>
              <strong class="pers-stat-value" data-test="stat-coverage">{{ formatRatio(stats?.profile_coverage) }}</strong>
            </div>
            <div class="pers-stat-tile">
              <span class="pers-hint">{{ t("personalization.statColdRatio") }}</span>
              <strong class="pers-stat-value" data-test="stat-cold-ratio">{{ formatRatio(stats?.cold_start_ratio) }}</strong>
            </div>
            <div class="pers-stat-tile">
              <span class="pers-hint">{{ t("personalization.statWarmRatio") }}</span>
              <strong class="pers-stat-value">{{ formatRatio(stats?.warm_ratio) }}</strong>
            </div>
            <div class="pers-stat-tile">
              <span class="pers-hint">{{ t("personalization.statActiveRatio") }}</span>
              <strong class="pers-stat-value">{{ formatRatio(stats?.active_ratio) }}</strong>
            </div>
            <div class="pers-stat-tile">
              <span class="pers-hint">{{ t("personalization.statLastUpdate") }}</span>
              <strong class="pers-stat-time">{{ stats?.updated_at || t("personalization.emptyValue") }}</strong>
            </div>
          </div>
        </section>

        <section class="pers-panel" aria-labelledby="pers-ttl-heading">
          <h2 id="pers-ttl-heading" class="pers-panel__title">{{ t("personalization.statTtlLabel") }}</h2>
          <p class="pers-hint">{{ t("personalization.statCleanupHint") }}</p>
          <div class="pers-field-inline pers-ttl-row">
            <ElInputNumber
              v-model="form.ttlDays"
              :min="1"
              :max="365"
              controls-position="right"
              data-test="ttl-days-input"
            />
            <ElTag type="info" effect="plain">{{ t("personalization.statTtlLabel") }}: {{ form.ttlDays }}d</ElTag>
            <ElButton
              type="danger"
              plain
              data-test="cleanup-profiles-btn"
              @click="cleanupDialogOpen = true"
            >
              {{ t("personalization.statCleanupBtn") }}
            </ElButton>
          </div>
        </section>
      </ElTabPane>
    </ElTabs>

    <ElDialog
      v-model="personaDialogOpen"
      :title="editingPersona ? t('personalization.library.dialogEdit') : t('personalization.library.dialogCreate')"
      width="560px"
      data-test="persona-edit-dialog"
    >
      <ElForm label-position="top">
        <ElFormItem :label="t('personalization.library.nameLabel')" required>
          <ElInput v-model="personaForm.name" :placeholder="t('personalization.library.namePlaceholder')" data-test="persona-name-input" />
        </ElFormItem>
        <ElFormItem :label="t('personalization.library.cohortLabel')">
          <ElRadioGroup v-model="personaForm.cohort" data-test="persona-cohort-radio">
            <ElRadioButton value="cold_start">{{ t("personalization.library.cohortCold") }}</ElRadioButton>
            <ElRadioButton value="warm">{{ t("personalization.library.cohortWarm") }}</ElRadioButton>
            <ElRadioButton value="active">{{ t("personalization.library.cohortActive") }}</ElRadioButton>
          </ElRadioGroup>
        </ElFormItem>
        <ElFormItem :label="t('personalization.library.brandsLabel')">
          <ElInput v-model="personaForm.brandsText" :placeholder="t('personalization.library.brandsPlaceholder')" data-test="persona-brands-input" />
        </ElFormItem>
        <ElFormItem :label="t('personalization.library.categoriesLabel')">
          <ElInput v-model="personaForm.categoriesText" :placeholder="t('personalization.library.categoriesPlaceholder')" data-test="persona-categories-input" />
        </ElFormItem>
        <div class="pers-form-grid-2">
          <ElFormItem :label="t('personalization.library.priceMinLabel')">
            <ElInputNumber v-model="personaForm.priceMin" :min="0" controls-position="right" data-test="persona-price-min" />
          </ElFormItem>
          <ElFormItem :label="t('personalization.library.priceMaxLabel')">
            <ElInputNumber v-model="personaForm.priceMax" :min="0" controls-position="right" data-test="persona-price-max" />
          </ElFormItem>
        </div>
        <ElFormItem :label="t('personalization.library.descLabel')">
          <ElInput v-model="personaForm.description" type="textarea" :rows="2" data-test="persona-desc-input" />
        </ElFormItem>
      </ElForm>
      <template #footer>
        <ElButton @click="personaDialogOpen = false">{{ t("personalization.library.cancel") }}</ElButton>
        <ElButton type="primary" :loading="personaSaving" data-test="persona-dialog-save" @click="savePersonaForm">
          {{ t("personalization.library.save") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      :model-value="deletePersonaTarget !== null"
      :title="t('personalization.library.deleteConfirmTitle')"
      width="420px"
      data-test="persona-delete-dialog"
      @update:model-value="deletePersonaTarget = null"
    >
      <p>{{ t("personalization.library.deleteConfirmText", { name: deletePersonaTarget?.name ?? "" }) }}</p>
      <template #footer>
        <ElButton @click="deletePersonaTarget = null">{{ t("personalization.library.cancel") }}</ElButton>
        <ElButton type="danger" data-test="persona-delete-confirm" @click="confirmDeletePersona">
          {{ t("personalization.library.deleteBtn") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      :model-value="providerDialogOpen"
      :title="editingProvider ? t('personalization.providerDialogEdit') : t('personalization.providerDialogCreate')"
      width="560px"
      data-test="provider-dialog"
      @update:model-value="providerDialogOpen = $event"
    >
      <ElForm label-position="top">
        <ElFormItem :label="t('personalization.providerNameLabel')" required>
          <ElInput
            v-model="providerForm.name"
            :placeholder="t('personalization.providerNamePlaceholder')"
            data-test="provider-name-input"
          />
        </ElFormItem>
        <ElFormItem :label="t('personalization.providerModeLabel')">
          <ElSelect v-model="providerForm.mode" :placeholder="t('personalization.providerModeLabel')" data-test="provider-mode-select">
            <ElOption :label="t('personalization.providerModeBuiltin')" value="telemetry_builtin" />
            <ElOption :label="t('personalization.providerModeExternal')" value="external_http" />
            <ElOption :label="t('personalization.providerModeInline')" value="request_inline" />
          </ElSelect>
        </ElFormItem>
        <ElFormItem v-if="providerForm.mode === 'external_http'" :label="t('personalization.providerEndpointLabel')" required>
          <ElInput
            v-model="providerForm.endpoint_url!"
            :placeholder="t('personalization.providerEndpointPlaceholder')"
            data-test="provider-endpoint-input"
          />
        </ElFormItem>
        <ElFormItem :label="t('personalization.providerAuthLabel')">
          <ElInput
            v-model="providerForm.auth_header"
            type="password"
            show-password
            :placeholder="t('personalization.providerAuthPlaceholder')"
            data-test="provider-auth-input"
          />
        </ElFormItem>
        <div class="pers-form-grid-2">
          <ElFormItem :label="t('personalization.providerTimeoutLabel')">
            <ElInputNumber
              v-model="providerForm.timeout_ms!"
              :min="5"
              :max="1000"
              controls-position="right"
              data-test="provider-timeout-input"
            />
          </ElFormItem>
          <ElFormItem :label="t('personalization.providerCacheLabel')">
            <ElInputNumber
              v-model="providerForm.cache_ttl_sec!"
              :min="1"
              :max="3600"
              controls-position="right"
              data-test="provider-cache-input"
            />
          </ElFormItem>
        </div>
        <ElFormItem :label="t('personalization.providerStatusLabel')">
          <ElRadioGroup v-model="providerForm.status" data-test="provider-status-radio">
            <ElRadioButton value="active">{{ t("personalization.statusActive") }}</ElRadioButton>
            <ElRadioButton value="inactive">{{ t("personalization.statusInactive") }}</ElRadioButton>
          </ElRadioGroup>
        </ElFormItem>
      </ElForm>
      <template #footer>
        <ElButton data-test="provider-dialog-cancel" @click="providerDialogOpen = false">
          {{ t("personalization.cancel") }}
        </ElButton>
        <ElButton type="primary" :loading="providerSaving" data-test="provider-dialog-save" @click="saveProvider">
          {{ t("personalization.saveSettings") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      :model-value="deleteTarget !== null"
      :title="t('personalization.deleteAction')"
      width="420px"
      data-test="provider-delete-dialog"
      @update:model-value="deleteTarget = null"
    >
      <p>{{ t("personalization.providerDeleteConfirm", { name: deleteTarget?.name ?? "" }) }}</p>
      <template #footer>
        <ElButton @click="deleteTarget = null">{{ t("personalization.cancel") }}</ElButton>
        <ElButton type="danger" data-test="provider-delete-confirm" @click="confirmDeleteProvider">
          {{ t("personalization.deleteAction") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="applyDialogOpen"
      :title="t('personalization.applyDialogTitle')"
      width="520px"
      data-test="apply-pipeline-dialog"
    >
      <p class="pers-hint">{{ t("personalization.applyHint") }}</p>
      <ElForm label-position="top">
        <ElFormItem :label="t('personalization.applyPipelineLabel')" required>
          <ElSelect
            v-model="applyProfileId"
            :placeholder="t('personalization.applyPipelinePlaceholder')"
            data-test="apply-pipeline-select"
          >
            <ElOption
              v-for="profile in pipelineProfiles"
              :key="profile.id"
              :label="profile.name || profile.slug"
              :value="profile.id"
            />
          </ElSelect>
        </ElFormItem>
      </ElForm>
      <p v-if="pipelineProfiles.length === 0" class="pers-hint">{{ t("personalization.noPipelines") }}</p>
      <template #footer>
        <ElButton @click="applyDialogOpen = false">{{ t("personalization.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :disabled="!applyProfileId"
          :loading="applyingDraft"
          data-test="apply-pipeline-confirm"
          @click="confirmApplyToPipeline"
        >
          {{ t("personalization.applyConfirm") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="cleanupDialogOpen"
      :title="t('personalization.statCleanupBtn')"
      width="420px"
      data-test="cleanup-dialog"
    >
      <p>{{ t("personalization.statCleanupHint") }}</p>
      <template #footer>
        <ElButton @click="cleanupDialogOpen = false">{{ t("personalization.cancel") }}</ElButton>
        <ElButton type="danger" :loading="cleaningUp" data-test="cleanup-confirm-btn" @click="confirmCleanup">
          {{ t("personalization.confirm") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.pers-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.pers-alert {
  margin-bottom: 4px;
}

.pers-panel {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-md, 8px);
  padding: 16px;
  margin-bottom: 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.pers-panel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.pers-panel__title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
}

.pers-field-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.pers-field-inline {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.pers-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--text);
}

.pers-hint {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

.pers-value {
  font-size: 13px;
  font-weight: 600;
  color: var(--accent);
}

.pers-preset-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.pers-slider-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 16px;
}

.pers-slider-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.pers-switch-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 12px;
  align-items: center;
}

.pers-switch-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.pers-select {
  max-width: 360px;
}

.pers-stat-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 12px;
}

.pers-stat-tile {
  background: var(--surface-inset);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm, 6px);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pers-stat-value {
  font-size: 20px;
  font-weight: 600;
  color: var(--text);
}

.pers-stat-time {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
  word-break: break-all;
}

.pers-ttl-row {
  margin-top: 4px;
}

.pers-inline-slider {
  flex: 1;
  max-width: 360px;
}

.pers-purchased-row {
  max-width: 560px;
}

.pers-form-grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
</style>
