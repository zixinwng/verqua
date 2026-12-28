<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  ElInputNumber,
  ElMessage,
  ElMessageBox,
  ElOption,
  ElSelect,
  ElSwitch,
  ElTabPane,
  ElTable,
  ElTableColumn,
  ElTabs,
} from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  suggestApi,
  type SuggestConfigDto,
  type SuggestDictionaryEntry,
  type SuggestMode,
  type SuggestPreset,
  type SuggestPreviewResponse,
} from "../../api/suggest";
import { effectiveProjectRole } from "../../navigation";
import { useAuthStore } from "../../stores/auth";
import { useProjectStore } from "../../stores/project";
import EmptyState from "../../ui-kit/EmptyState.vue";
import FormSection from "../../ui-kit/FormSection.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";

const { t } = useI18n();
const auth = useAuthStore();
const projectStore = useProjectStore();

const projectId = computed(() => projectStore.activeProjectId ?? "");
const canEdit = computed(() => {
  const role = effectiveProjectRole(auth.role, auth.projectRoles, projectId.value || undefined);
  return role === "project_admin" || role === "editor";
});

const activeTab = ref<"config" | "preview">("config");
const loading = ref(false);
const saving = ref(false);
const rebuilding = ref(false);
const testing = ref(false);
const config = ref<SuggestConfigDto | null>(null);

const form = reactive({
  enabled: false,
  mode: "builtin" as SuggestMode,
  external_endpoint_url: "",
  provider_preset: "verqua_v1" as SuggestPreset,
  auth_header: "",
  clear_auth_header: false,
  timeout_ms: 40,
  lookback_days: 30,
  zero_result_guard_threshold: 0.5,
  weight_pv: 0.55,
  weight_ctr: 0.25,
  weight_manual: 0.2,
});

const testResult = ref<{ ok: boolean; latency_ms: number; error?: string } | null>(null);

const dictionary = ref<SuggestDictionaryEntry[]>([]);
const dictSearch = ref("");
const dictDialogOpen = ref(false);
const dictSaving = ref(false);
const editingEntry = ref<SuggestDictionaryEntry | null>(null);
const dictForm = reactive({
  term: "",
  pinyin_override: "",
  manual_boost: 1,
  category: "",
  enabled: true,
});

const previewPrefix = ref("");
const previewLimit = ref(8);
const previewLoading = ref(false);
const previewResult = ref<SuggestPreviewResponse | null>(null);

const modeLabel = computed(() => t(`suggest.modes.${form.mode}`));
const healthTone = computed<StatusTone>(() => {
  if (config.value?.last_health_status === "healthy") return "success";
  if (config.value?.last_health_status === "unhealthy") return "danger";
  return "neutral";
});
const healthLabel = computed(() => {
  if (config.value?.last_health_status === "healthy") {
    return config.value.last_latency_ms !== null
      ? t("suggest.health.healthyWithLatency", { ms: Math.round(config.value.last_latency_ms) })
      : t("suggest.health.healthy");
  }
  if (config.value?.last_health_status === "unhealthy") return t("suggest.health.unhealthy");
  return t("suggest.health.unchecked");
});

function syncFormFromConfig(dto: SuggestConfigDto) {
  form.enabled = dto.enabled;
  form.mode = dto.mode;
  form.external_endpoint_url = dto.external_endpoint_url ?? "";
  form.provider_preset = dto.provider_preset;
  form.auth_header = "";
  form.clear_auth_header = false;
  form.timeout_ms = dto.timeout_ms;
  form.lookback_days = dto.lookback_days;
  form.zero_result_guard_threshold = dto.zero_result_guard_threshold;
  form.weight_pv = dto.weights.pv;
  form.weight_ctr = dto.weights.ctr;
  form.weight_manual = dto.weights.manual;
}

async function loadAll() {
  if (!projectId.value) return;
  loading.value = true;
  try {
    const [cfgRes, dictRes] = await Promise.all([
      suggestApi.getConfig(projectId.value),
      suggestApi.listDictionary(projectId.value, dictSearch.value),
    ]);
    config.value = cfgRes.item;
    syncFormFromConfig(cfgRes.item);
    dictionary.value = dictRes.items;
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t("suggest.messages.loadFailed"));
  } finally {
    loading.value = false;
  }
}

async function loadDictionary() {
  if (!projectId.value) return;
  try {
    const dictRes = await suggestApi.listDictionary(projectId.value, dictSearch.value);
    dictionary.value = dictRes.items;
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t("suggest.messages.loadFailed"));
  }
}

async function saveConfig() {
  if (!projectId.value || !canEdit.value) return;
  saving.value = true;
  try {
    const res = await suggestApi.updateConfig(projectId.value, {
      enabled: form.enabled,
      mode: form.mode,
      external_endpoint_url: form.external_endpoint_url.trim() || null,
      provider_preset: form.provider_preset,
      ...(form.auth_header.trim() ? { auth_header: form.auth_header.trim() } : {}),
      ...(form.clear_auth_header ? { clear_auth_header: true } : {}),
      timeout_ms: form.timeout_ms,
      lookback_days: form.lookback_days,
      zero_result_guard_threshold: form.zero_result_guard_threshold,
      weights: {
        pv: form.weight_pv,
        ctr: form.weight_ctr,
        manual: form.weight_manual,
      },
    });
    config.value = res.item;
    syncFormFromConfig(res.item);
    ElMessage.success(t("suggest.messages.saved"));
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t("suggest.messages.saveFailed"));
  } finally {
    saving.value = false;
  }
}

async function onRebuildSnapshot() {
  if (!projectId.value || !canEdit.value) return;
  rebuilding.value = true;
  try {
    const res = await suggestApi.rebuildSnapshot(projectId.value);
    config.value = res.config;
    ElMessage.success(
      t("suggest.messages.snapshotRebuilt", {
        count: res.snapshot_count,
        suppressed: res.suppressed_count,
      }),
    );
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t("suggest.messages.rebuildFailed"));
  } finally {
    rebuilding.value = false;
  }
}

async function onTestConnection() {
  if (!projectId.value || !canEdit.value) return;
  testing.value = true;
  testResult.value = null;
  try {
    const res = await suggestApi.testConnection(projectId.value, {
      ...(form.external_endpoint_url.trim() &&
      form.external_endpoint_url.trim() !== (config.value?.external_endpoint_url ?? "")
        ? { external_endpoint_url: form.external_endpoint_url.trim() }
        : {}),
      ...(form.auth_header.trim() ? { auth_header: form.auth_header.trim() } : {}),
      timeout_ms: form.timeout_ms,
    });
    testResult.value = res;
    if (res.ok) {
      ElMessage.success(t("suggest.messages.testOk", { ms: Math.round(res.latency_ms) }));
    } else {
      ElMessage.warning(res.error ?? t("suggest.messages.testFailed"));
    }
    await loadAll();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t("suggest.messages.testFailed"));
  } finally {
    testing.value = false;
  }
}

function openCreateDict() {
  editingEntry.value = null;
  dictForm.term = "";
  dictForm.pinyin_override = "";
  dictForm.manual_boost = 1;
  dictForm.category = "";
  dictForm.enabled = true;
  dictDialogOpen.value = true;
}

function openEditDict(entry: SuggestDictionaryEntry) {
  editingEntry.value = entry;
  dictForm.term = entry.term;
  dictForm.pinyin_override = entry.pinyin_override ?? "";
  dictForm.manual_boost = entry.manual_boost;
  dictForm.category = entry.category ?? "";
  dictForm.enabled = entry.enabled;
  dictDialogOpen.value = true;
}

async function saveDictEntry() {
  if (!projectId.value || !canEdit.value) return;
  if (!dictForm.term.trim()) {
    ElMessage.warning(t("suggest.messages.termRequired"));
    return;
  }
  dictSaving.value = true;
  try {
    const payload = {
      term: dictForm.term.trim(),
      pinyin_override: dictForm.pinyin_override.trim() || null,
      manual_boost: dictForm.manual_boost,
      category: dictForm.category.trim() || null,
      enabled: dictForm.enabled,
    };
    if (editingEntry.value) {
      await suggestApi.updateDictionaryEntry(projectId.value, editingEntry.value.id, payload);
    } else {
      await suggestApi.createDictionaryEntry(projectId.value, payload);
    }
    dictDialogOpen.value = false;
    ElMessage.success(t("suggest.messages.dictSaved"));
    await loadDictionary();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t("suggest.messages.saveFailed"));
  } finally {
    dictSaving.value = false;
  }
}

async function removeDictEntry(entry: SuggestDictionaryEntry) {
  if (!projectId.value || !canEdit.value) return;
  try {
    await ElMessageBox.confirm(
      t("suggest.dictionary.confirmDelete", { term: entry.term }),
      t("suggest.dictionary.deleteTitle"),
      { type: "warning" },
    );
    await suggestApi.deleteDictionaryEntry(projectId.value, entry.id);
    ElMessage.success(t("suggest.messages.dictDeleted"));
    await loadDictionary();
  } catch {
    // cancelled
  }
}

async function runPreview() {
  if (!projectId.value) return;
  previewLoading.value = true;
  try {
    previewResult.value = await suggestApi.preview(
      projectId.value,
      previewPrefix.value,
      previewLimit.value,
    );
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t("suggest.messages.previewFailed"));
  } finally {
    previewLoading.value = false;
  }
}

watch(projectId, () => {
  previewResult.value = null;
  testResult.value = null;
  void loadAll();
});

onMounted(() => {
  void loadAll();
});
</script>

<template>
  <div class="sl-stack" data-test="rules-suggest-page">
    <PageHeader
      :eyebrow="t('nav.top.governance')"
      :title="t('nav.sidebar.rules.suggest')"
      :subtitle="t('suggest.subtitle')"
    >
      <template #actions>
        <div class="sl-inline sl-wrap">
          <StatusBadge :tone="form.enabled ? 'success' : 'neutral'">
            {{ form.enabled ? t("suggest.status.enabled") : t("suggest.status.disabled") }}
          </StatusBadge>
          <StatusBadge tone="info">
            {{ modeLabel }}
          </StatusBadge>
          <StatusBadge v-if="form.mode !== 'builtin'" :tone="healthTone">
            {{ healthLabel }}
          </StatusBadge>
          <ElSwitch
            v-model="form.enabled"
            :disabled="!canEdit"
            data-test="suggest-enable-switch"
            :aria-label="t('suggest.fields.enabled')"
          />
        </div>
      </template>
    </PageHeader>

    <ElTabs v-model="activeTab" data-test="suggest-tabs">
      <ElTabPane :label="t('suggest.tabs.config')" name="config">
        <div class="sl-stack" v-loading="loading">
          <section class="sl-card sl-stack">
            <FormSection
              :title="t('suggest.sections.general')"
              :description="t('suggest.sections.generalDesc')"
            >
              <ElForm label-position="top">
                <ElFormItem :label="t('suggest.fields.mode')">
                  <ElSelect
                    :placeholder="t('common.ph.suggestMode')"
                    v-model="form.mode"
                    :disabled="!canEdit"
                    data-test="suggest-mode-select"
                  >
                    <ElOption :label="t('suggest.modes.builtin')" value="builtin" />
                    <ElOption :label="t('suggest.modes.external')" value="external" />
                    <ElOption :label="t('suggest.modes.hybrid')" value="hybrid" />
                  </ElSelect>
                </ElFormItem>
              </ElForm>
            </FormSection>

            <FormSection
              v-if="form.mode !== 'external'"
              :title="t('suggest.sections.builtin')"
              :description="t('suggest.sections.builtinDesc')"
            >
              <ElForm label-position="top">
                <div class="sl-form-grid sl-form-grid--three">
                  <ElFormItem :label="t('suggest.fields.lookbackDays')">
                    <ElInputNumber
                      v-model="form.lookback_days"
                      :min="1"
                      :max="90"
                      :disabled="!canEdit"
                    />
                  </ElFormItem>
                  <ElFormItem :label="t('suggest.fields.zeroResultThreshold')">
                    <ElInputNumber
                      v-model="form.zero_result_guard_threshold"
                      :min="0"
                      :max="1"
                      :step="0.05"
                      :disabled="!canEdit"
                    />
                  </ElFormItem>
                  <ElFormItem :label="t('suggest.fields.snapshotInfo')">
                    <div class="sl-inline sl-wrap">
                      <span>
                        {{
                          t("suggest.snapshotCount", {
                            count: config?.snapshot_count ?? 0,
                          })
                        }}
                      </span>
                      <ElButton
                        :disabled="!canEdit"
                        :loading="rebuilding"
                        data-test="suggest-rebuild-btn"
                        @click="onRebuildSnapshot"
                      >
                        {{ t("suggest.actions.rebuildSnapshot") }}
                      </ElButton>
                    </div>
                  </ElFormItem>
                </div>
                <div class="sl-form-grid sl-form-grid--three">
                  <ElFormItem :label="t('suggest.fields.weightPv')">
                    <ElInputNumber
                      v-model="form.weight_pv"
                      :min="0"
                      :max="10"
                      :step="0.05"
                      :disabled="!canEdit"
                    />
                  </ElFormItem>
                  <ElFormItem :label="t('suggest.fields.weightCtr')">
                    <ElInputNumber
                      v-model="form.weight_ctr"
                      :min="0"
                      :max="10"
                      :step="0.05"
                      :disabled="!canEdit"
                    />
                  </ElFormItem>
                  <ElFormItem :label="t('suggest.fields.weightManual')">
                    <ElInputNumber
                      v-model="form.weight_manual"
                      :min="0"
                      :max="10"
                      :step="0.05"
                      :disabled="!canEdit"
                    />
                  </ElFormItem>
                </div>
              </ElForm>
            </FormSection>

            <FormSection
              v-if="form.mode !== 'builtin'"
              :title="t('suggest.sections.external')"
              :description="t('suggest.sections.externalDesc')"
            >
              <ElForm label-position="top">
                <div class="sl-form-grid sl-form-grid--two">
                  <ElFormItem :label="t('suggest.fields.externalUrl')">
                    <ElInput
                      v-model="form.external_endpoint_url"
                      :disabled="!canEdit"
                      :placeholder="t('suggest.placeholders.externalUrl')"
                      data-test="suggest-external-url-input"
                    />
                  </ElFormItem>
                  <ElFormItem :label="t('suggest.fields.providerPreset')">
                    <ElSelect
                      :placeholder="t('common.ph.providerPreset')"
                      v-model="form.provider_preset"
                      :disabled="!canEdit"
                    >
                      <ElOption :label="t('suggest.presets.verqua_v1')" value="verqua_v1" />
                      <ElOption :label="t('suggest.presets.es_completion')" value="es_completion" />
                      <ElOption
                        :label="t('suggest.presets.custom_json_mapping')"
                        value="custom_json_mapping"
                      />
                    </ElSelect>
                  </ElFormItem>
                </div>
                <div class="sl-form-grid sl-form-grid--two">
                  <ElFormItem :label="t('suggest.fields.authHeader')">
                    <ElInput
                      v-model="form.auth_header"
                      type="password"
                      show-password
                      :disabled="!canEdit"
                      :placeholder="
                        config?.has_auth_secret
                          ? t('suggest.placeholders.secretConfigured')
                          : t('suggest.placeholders.authHeader')
                      "
                    />
                  </ElFormItem>
                  <ElFormItem :label="t('suggest.fields.timeoutMs')">
                    <ElInputNumber
                      v-model="form.timeout_ms"
                      :min="10"
                      :max="500"
                      :disabled="!canEdit"
                    />
                  </ElFormItem>
                </div>
                <div class="sl-inline sl-wrap">
                  <ElButton
                    :disabled="!canEdit"
                    :loading="testing"
                    data-test="suggest-test-btn"
                    @click="onTestConnection"
                  >
                    {{ t("suggest.actions.testConnection") }}
                  </ElButton>
                  <StatusBadge v-if="testResult" :tone="testResult.ok ? 'success' : 'danger'">
                    {{
                      testResult.ok
                        ? t("suggest.messages.testOk", { ms: Math.round(testResult.latency_ms) })
                        : testResult.error ?? t("suggest.messages.testFailed")
                    }}
                  </StatusBadge>
                  <StatusBadge v-if="config?.has_auth_secret" tone="info">
                    {{ t("suggest.secretSaved") }}
                  </StatusBadge>
                </div>
              </ElForm>
            </FormSection>

            <div class="sl-inline">
              <ElButton
                type="primary"
                :disabled="!canEdit"
                :loading="saving"
                data-test="suggest-save-btn"
                @click="saveConfig"
              >
                {{ t("suggest.actions.saveConfig") }}
              </ElButton>
            </div>
          </section>

          <section class="sl-card sl-stack">
            <div class="sl-inline sl-between sl-wrap">
              <div>
                <h3>{{ t("suggest.dictionary.title") }}</h3>
                <p class="sl-muted">{{ t("suggest.dictionary.desc") }}</p>
              </div>
              <div class="sl-inline">
                <ElInput
                  v-model="dictSearch"
                  clearable
                  :placeholder="t('suggest.dictionary.searchPlaceholder')"
                  @keyup.enter="loadDictionary"
                  @clear="loadDictionary"
                />
                <ElButton
                  type="primary"
                  :disabled="!canEdit"
                  data-test="suggest-dict-add-btn"
                  @click="openCreateDict"
                >
                  {{ t("suggest.dictionary.add") }}
                </ElButton>
              </div>
            </div>

            <ElTable v-if="dictionary.length > 0" :data="dictionary" stripe>
              <ElTableColumn prop="term" :label="t('suggest.dictionary.colTerm')" min-width="180" />
              <ElTableColumn
                prop="pinyin_override"
                :label="t('suggest.dictionary.colPinyin')"
                min-width="140"
              />
              <ElTableColumn
                prop="manual_boost"
                :label="t('suggest.dictionary.colBoost')"
                width="120"
              />
              <ElTableColumn
                prop="category"
                :label="t('suggest.dictionary.colCategory')"
                min-width="140"
              />
              <ElTableColumn :label="t('suggest.dictionary.colStatus')" width="110">
                <template #default="{ row }">
                  <StatusBadge :tone="row.enabled ? 'success' : 'neutral'">
                    {{ row.enabled ? t("suggest.status.enabled") : t("suggest.status.disabled") }}
                  </StatusBadge>
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('suggest.dictionary.colActions')" width="168" fixed="right">
                <template #default="{ row }">
                  <div class="sl-table-actions">
                    <ElButton
                      size="small"
                      :disabled="!canEdit"
                      @click="openEditDict(row as SuggestDictionaryEntry)"
                    >
                      {{ t("suggest.actions.edit") }}
                    </ElButton>
                    <ElButton
                      size="small"
                      type="danger"
                      plain
                      :disabled="!canEdit"
                      @click="removeDictEntry(row as SuggestDictionaryEntry)"
                    >
                      {{ t("suggest.actions.delete") }}
                    </ElButton>
                  </div>
                </template>
              </ElTableColumn>
            </ElTable>
            <EmptyState
              v-else
              :title="t('suggest.dictionary.emptyTitle')"
              :description="t('suggest.dictionary.emptyDesc')"
            />
          </section>
        </div>
      </ElTabPane>

      <ElTabPane :label="t('suggest.tabs.preview')" name="preview">
        <section class="sl-card sl-stack">
          <div class="sl-inline sl-wrap">
            <ElInput
              v-model="previewPrefix"
              :placeholder="t('suggest.preview.prefixPlaceholder')"
              data-test="suggest-preview-input"
              @keyup.enter="runPreview"
            />
            <ElInputNumber
              v-model="previewLimit"
              :min="1"
              :max="20"
              :aria-label="t('suggest.preview.limitLabel')"
            />
            <ElButton
              type="primary"
              :loading="previewLoading"
              data-test="suggest-preview-btn"
              @click="runPreview"
            >
              {{ t("suggest.actions.runPreview") }}
            </ElButton>
          </div>

          <div v-if="previewResult" class="sl-inline sl-wrap" data-test="suggest-preview-meta">
            <StatusBadge tone="info">
              {{
                t("suggest.preview.metaMode", {
                  mode: previewResult.meta.provider_mode,
                })
              }}
            </StatusBadge>
            <StatusBadge tone="neutral">
              {{ t("suggest.preview.metaLatency", { ms: previewResult.meta.took_ms }) }}
            </StatusBadge>
            <StatusBadge :tone="previewResult.meta.fail_open ? 'warning' : 'success'">
              {{
                previewResult.meta.fail_open
                  ? t("suggest.preview.failOpenTrue")
                  : t("suggest.preview.failOpenFalse")
              }}
            </StatusBadge>
          </div>

          <ElTable
            v-if="previewResult && previewResult.items.length > 0"
            :data="previewResult.items"
            stripe
            data-test="suggest-preview-table"
          >
            <ElTableColumn prop="text" :label="t('suggest.preview.colText')" min-width="220" />
            <ElTableColumn :label="t('suggest.preview.colSource')" width="180">
              <template #default="{ row }">
                <StatusBadge tone="info">{{ row.source }}</StatusBadge>
              </template>
            </ElTableColumn>
            <ElTableColumn prop="score" :label="t('suggest.preview.colScore')" width="120" />
            <ElTableColumn prop="tag" :label="t('suggest.preview.colTag')" width="120" />
          </ElTable>
          <EmptyState
            v-else-if="previewResult"
            :title="t('suggest.preview.emptyTitle')"
            :description="t('suggest.preview.emptyDesc')"
          />
          <EmptyState
            v-else
            :title="t('suggest.preview.readyTitle')"
            :description="t('suggest.preview.readyDesc')"
          />
        </section>
      </ElTabPane>
    </ElTabs>

    <ElDialog
      v-model="dictDialogOpen"
      :title="editingEntry ? t('suggest.dictionary.editTitle') : t('suggest.dictionary.addTitle')"
      width="480px"
      align-center
      data-test="suggest-dict-dialog"
    >
      <ElForm label-position="top">
        <ElFormItem :label="t('suggest.dictionary.colTerm')" required>
          <ElInput
            v-model="dictForm.term"
            data-test="suggest-dict-term-input"
            :placeholder="t('suggest.dictionary.termPlaceholder')"
          />
        </ElFormItem>
        <ElFormItem :label="t('suggest.dictionary.colPinyin')">
          <ElInput
            v-model="dictForm.pinyin_override"
            :placeholder="t('suggest.dictionary.pinyinPlaceholder')"
          />
        </ElFormItem>
        <ElFormItem :label="t('suggest.dictionary.colBoost')">
          <ElInputNumber v-model="dictForm.manual_boost" :min="0" :max="100" :step="0.5" />
        </ElFormItem>
        <ElFormItem :label="t('suggest.dictionary.colCategory')">
          <ElInput v-model="dictForm.category" />
        </ElFormItem>
        <ElFormItem :label="t('suggest.dictionary.colStatus')">
          <ElSwitch v-model="dictForm.enabled" />
        </ElFormItem>
      </ElForm>
      <template #footer>
        <ElButton @click="dictDialogOpen = false">{{ t("suggest.actions.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="dictSaving"
          data-test="suggest-dict-submit-btn"
          @click="saveDictEntry"
        >
          {{ t("suggest.actions.confirm") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>
