<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElInput,
  ElInputNumber,
  ElOption,
  ElRadioButton,
  ElRadioGroup,
  ElSelect,
  ElStep,
  ElSteps,
  ElSwitch,
  ElTabPane,
  ElTabs,
  ElTag,
} from "element-plus";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import {
  casesApi,
  evalApi,
  platformApi,
  type LlmProvider,
  type QuerySet,
  type QuerySetDetailResponse,
} from "../../api/client";
import { useProjectStore } from "../../stores/project";
import { parseQueryBatch } from "../../utils/evalMetrics";

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    clusterId?: string;
    prefillQueries?: string[];
    defaultName?: string;
    defaultQuerySetId?: string;
  }>(),
  {
    clusterId: "",
    prefillQueries: () => [],
    defaultName: "",
    defaultQuerySetId: "",
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  created: [roundId: string];
}>();

const { t } = useI18n();
const router = useRouter();
const projectStore = useProjectStore();

const MODES = ["llm_cascade", "llm_panel", "llm_human", "human"] as const;
const STEP_KEYS = ["stepBasic", "stepMode", "stepReview", "stepSubmit"] as const;

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value),
});

const step = ref(0);
const projectId = computed(() => projectStore.activeProjectId);
const name = ref("");
const queryInputTab = ref<"query_set" | "manual">("query_set");
const rawQueries = ref("");
const mode = ref<(typeof MODES)[number]>("llm_cascade");
const llmProviderId = ref("");
const preannotate = ref(true);
const reuseGoldLabels = ref(true);
const sourceMode = ref<"connector" | "manual">("connector");
const env = ref<"primary" | "staging">("primary");
const topK = ref(10);
const providers = ref<LlmProvider[]>([]);
const submitting = ref(false);
const error = ref("");
const querySets = ref<QuerySet[]>([]);
const selectedQuerySetId = ref("");
const selectedQuerySetDetail = ref<QuerySetDetailResponse | null>(null);
const querySetLoading = ref(false);
const importFileInput = ref<HTMLInputElement | null>(null);

const parseResult = computed<{ queries: ReturnType<typeof parseQueryBatch>; error: boolean }>(() => {
  try {
    return { queries: parseQueryBatch(rawQueries.value), error: false };
  } catch {
    return { queries: [], error: true };
  }
});

const selectedProject = computed(() => projectStore.activeProject);
const selectedProvider = computed(
  () => providers.value.find((provider) => provider.id === llmProviderId.value) ?? null,
);

const effectiveQueryCount = computed(() => {
  if (queryInputTab.value === "query_set" && selectedQuerySetDetail.value) {
    return selectedQuerySetDetail.value.items.length;
  }
  return parseResult.value.queries.length;
});

const effectivePreviewQueries = computed(() => {
  if (queryInputTab.value === "query_set" && selectedQuerySetDetail.value) {
    return selectedQuerySetDetail.value.items.slice(0, 12).map((item) => item.query);
  }
  return parseResult.value.queries.slice(0, 12).map((entry) => entry.query);
});

function stepTitle(index: number): string {
  return t(`eval.roundWizard.${STEP_KEYS[index]}`);
}

function modeLabel(value: string): string {
  const key = `eval.rounds.mode.${value}`;
  const translated = t(key);
  return translated === key ? value : translated;
}

async function loadProviders() {
  try {
    providers.value = await platformApi.listLlmProviders();
  } catch {
    providers.value = [];
  }
}

async function loadQuerySets() {
  try {
    querySets.value = await platformApi.listQuerySets(
      projectId.value ? { project_id: projectId.value } : {},
    );
    if (props.defaultQuerySetId && querySets.value.some((q) => q.id === props.defaultQuerySetId)) {
      selectedQuerySetId.value = props.defaultQuerySetId;
      queryInputTab.value = "query_set";
      await applyQuerySet();
    }
  } catch {
    querySets.value = [];
  }
}

async function applyQuerySet() {
  const id = selectedQuerySetId.value;
  if (!id) {
    selectedQuerySetDetail.value = null;
    return;
  }
  querySetLoading.value = true;
  try {
    const detail = await platformApi.getQuerySet(id);
    selectedQuerySetDetail.value = detail;
    if (!name.value.trim()) name.value = detail.item.name;
  } catch {
    selectedQuerySetDetail.value = null;
    error.value = t("eval.roundWizard.parseError");
  } finally {
    querySetLoading.value = false;
  }
}

async function loadClusterQueries() {
  if (!props.clusterId) return;
  try {
    const cluster = await casesApi.getCluster(props.clusterId);
    const queries = (cluster.representative_queries ?? [])
      .map((entry) => entry.query.trim())
      .filter(Boolean);
    if (queries.length > 0 && !rawQueries.value.trim()) {
      rawQueries.value = queries.join("\n");
      queryInputTab.value = "manual";
    }
    if (!name.value.trim() && cluster.title) {
      name.value = cluster.title;
    }
  } catch {
    // Optional prefill
  }
}

function applySample() {
  rawQueries.value = t("eval.roundWizard.sampleQueries");
  queryInputTab.value = "manual";
}

function triggerImportFile() {
  importFileInput.value?.click();
}

function onImportFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    rawQueries.value = String(reader.result ?? "");
    queryInputTab.value = "manual";
  };
  reader.readAsText(file);
  input.value = "";
}

function resetForm() {
  step.value = 0;
  name.value = props.defaultName || "";
  rawQueries.value = "";
  mode.value = "llm_cascade";
  llmProviderId.value = "";
  preannotate.value = true;
  reuseGoldLabels.value = true;
  sourceMode.value = "connector";
  env.value = "primary";
  topK.value = 10;
  selectedQuerySetId.value = "";
  selectedQuerySetDetail.value = null;
  queryInputTab.value = props.prefillQueries.length > 0 || props.clusterId ? "manual" : "query_set";
  querySets.value = [];
  error.value = "";
}

watch(mode, (val) => {
  preannotate.value = val !== "human";
});

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      resetForm();
      if (props.prefillQueries.length > 0) {
        rawQueries.value = props.prefillQueries.join("\n");
        queryInputTab.value = "manual";
      } else if (props.clusterId) {
        void loadClusterQueries();
      }
      void loadProviders();
      void loadQuerySets();
    }
  },
  { immediate: true },
);

watch(projectId, () => {
  if (props.modelValue) void loadQuerySets();
});

function validateStepOne(): boolean {
  if (!projectId.value) {
    error.value = t("eval.roundWizard.projectRequired");
    return false;
  }
  if (!name.value.trim()) {
    error.value = t("eval.roundWizard.nameRequired");
    return false;
  }
  if (queryInputTab.value === "query_set") {
    if (!selectedQuerySetId.value || !selectedQuerySetDetail.value) {
      error.value = t("eval.roundWizard.queriesEmpty");
      return false;
    }
    if (selectedQuerySetDetail.value.items.length === 0) {
      error.value = t("eval.roundWizard.queriesEmpty");
      return false;
    }
    return true;
  }
  if (parseResult.value.error) {
    error.value = t("eval.roundWizard.parseError");
    return false;
  }
  if (parseResult.value.queries.length === 0) {
    error.value = t("eval.roundWizard.queriesEmpty");
    return false;
  }
  return true;
}

function next() {
  error.value = "";
  if (step.value === 0 && !validateStepOne()) return;
  if (step.value < STEP_KEYS.length - 1) step.value += 1;
}

function prev() {
  error.value = "";
  if (step.value > 0) step.value -= 1;
}

async function submit() {
  error.value = "";
  if (!validateStepOne()) {
    step.value = 0;
    return;
  }
  submitting.value = true;
  try {
    const config: Record<string, unknown> = {};
    if (llmProviderId.value) config.llm_config_id = llmProviderId.value;
    const useQuerySet = queryInputTab.value === "query_set" && Boolean(selectedQuerySetId.value);
    const detail = await evalApi.createRound(projectId.value, {
      name: name.value.trim(),
      mode: mode.value,
      source_mode: sourceMode.value,
      reuse_gold_labels: reuseGoldLabels.value,
      ...(sourceMode.value === "connector" ? { env: env.value, top_k: topK.value } : {}),
      ...(useQuerySet ? { query_set_id: selectedQuerySetId.value } : {}),
      config,
      queries: useQuerySet
        ? undefined
        : sourceMode.value === "connector"
          ? parseResult.value.queries.map((entry) => ({
              query: entry.query,
              ...(entry.category !== undefined ? { category: entry.category } : {}),
              ...(entry.daily_pv !== undefined ? { daily_pv: entry.daily_pv } : {}),
            }))
          : parseResult.value.queries.map((entry) => ({
              query: entry.query,
              ...(entry.category !== undefined ? { category: entry.category } : {}),
              ...(entry.daily_pv !== undefined ? { daily_pv: entry.daily_pv } : {}),
              items: entry.items ?? [],
            })),
    });
    const roundId = detail.round.id;
    if (preannotate.value && mode.value !== "human") {
      try {
        await evalApi.preannotateRound(
          roundId,
          llmProviderId.value ? { llm_config_id: llmProviderId.value } : {},
        );
      } catch {
        // Round already exists; detail page can retry
      }
    }
    emit("created", roundId);
    visible.value = false;
    await router.push(`/eval/rounds/${roundId}`);
  } catch {
    error.value = t("eval.roundWizard.createFailed");
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <ElDialog
    v-model="visible"
    :title="t('eval.roundWizard.title')"
    width="760px"
    :close-on-click-modal="false"
    data-test="round-wizard-dialog"
  >
    <div class="sl-stack">
      <ElSteps :active="step" finish-status="success" align-center>
        <ElStep v-for="(key, index) in STEP_KEYS" :key="key" :title="stepTitle(index)" />
      </ElSteps>

      <template v-if="step === 0">
        <div class="rw-source-bar">
          <ElRadioGroup v-model="sourceMode" data-test="wizard-source-mode">
            <ElRadioButton value="connector">{{ t("projectScope.sourceModeConnector") }}</ElRadioButton>
            <ElRadioButton value="manual">{{ t("projectScope.sourceModeManual") }}</ElRadioButton>
          </ElRadioGroup>
          <ElTag v-if="sourceMode === 'connector'" type="success" size="small">
            {{ t("eval.roundsExt.wizardConnectorBadge") }}
          </ElTag>
        </div>

        <div v-if="sourceMode === 'connector'" class="rw-two-col" data-test="wizard-connector-options">
          <div class="sl-field">
            <span class="sl-field__label">{{ t("eval.gates.envLabel") }}</span>
            <ElSelect v-model="env" style="width: 100%" data-test="wizard-connector-env">
              <ElOption value="primary" :label="t('eval.gates.envPrimary')" />
              <ElOption value="staging" :label="t('eval.gates.envStaging')" />
            </ElSelect>
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("eval.gates.topKLabel") }}</span>
            <ElInputNumber v-model="topK" :min="1" :max="50" style="width: 100%" data-test="wizard-connector-topk" />
          </div>
        </div>

        <div class="sl-field">
          <span class="sl-field__label">{{ t("eval.roundWizard.name") }}</span>
          <ElInput
            v-model="name"
            :placeholder="t('eval.roundWizard.namePlaceholder')"
            data-test="wizard-name"
          />
        </div>

        <ElTabs v-model="queryInputTab">
          <ElTabPane :label="t('eval.roundsExt.wizardQuerySetTab')" name="query_set">
            <div class="sl-stack">
              <ElSelect
                v-model="selectedQuerySetId"
                filterable
                clearable
                :loading="querySetLoading"
                :placeholder="t('roundWizardExtra.querySetPlaceholder')"
                style="width: 100%"
                data-test="wizard-query-set"
                @change="applyQuerySet"
              >
                <ElOption
                  v-for="set in querySets"
                  :key="set.id"
                  :label="`${set.name} · v${set.version} (${set.item_count ?? 0})`"
                  :value="set.id"
                />
              </ElSelect>
              <div v-if="selectedQuerySetDetail" class="rw-preview-card" data-test="wizard-qs-preview">
                <div class="rw-preview-head">
                  <strong>{{ selectedQuerySetDetail.item.name }}</strong>
                  <ElTag size="small" type="info">
                    {{
                      t("eval.roundsExt.wizardQuerySetPreview", {
                        count: selectedQuerySetDetail.items.length,
                        method: t(`eval.querySetsExt.methods.${selectedQuerySetDetail.item.method ?? 'manual'}`),
                      })
                    }}
                  </ElTag>
                </div>
                <div class="rw-chip-list">
                  <ElTag
                    v-for="item in selectedQuerySetDetail.items.slice(0, 8)"
                    :key="item.id"
                    size="small"
                    type="info"
                  >
                    {{ item.query }}
                  </ElTag>
                </div>
              </div>
            </div>
          </ElTabPane>

          <ElTabPane :label="t('eval.roundsExt.wizardManualTab')" name="manual">
            <div class="sl-stack">
              <div class="sl-inline" style="justify-content: space-between; flex-wrap: wrap">
                <ElButton size="small" @click="triggerImportFile">
                  {{ t("eval.roundsExt.wizardImportResults") }}
                </ElButton>
                <input
                  ref="importFileInput"
                  type="file"
                  accept=".csv,.jsonl,.json,.txt"
                  style="display: none"
                  @change="onImportFile"
                />
                <ElButton size="small" data-test="wizard-preset-sample" @click="applySample">
                  {{ t("eval.roundWizard.presetSample") }}
                </ElButton>
              </div>
              <ElInput
                v-model="rawQueries"
                type="textarea"
                :rows="5"
                :placeholder="t('eval.roundWizard.queriesPlaceholder')"
                data-test="wizard-queries"
              />
            </div>
          </ElTabPane>
        </ElTabs>

        <span class="sl-field__hint" data-test="wizard-query-count">
          {{ t("eval.roundWizard.parsedCount", { count: effectiveQueryCount }) }}
        </span>
      </template>

      <template v-else-if="step === 1">
        <div class="rw-mode-grid" data-test="wizard-mode-cards">
          <button
            v-for="item in MODES"
            :key="item"
            type="button"
            class="rw-mode-card"
            :class="{ 'is-active': mode === item }"
            :data-test="`wizard-mode-${item}`"
            @click="mode = item"
          >
            <div class="rw-mode-title">{{ modeLabel(item) }}</div>
            <div class="rw-mode-code">{{ item }}</div>
          </button>
        </div>

        <div class="sl-field">
          <span class="sl-field__label">{{ t("eval.roundWizard.llmProvider") }}</span>
          <ElSelect
            v-model="llmProviderId"
            clearable
            :placeholder="t('eval.roundWizard.llmProviderPlaceholder')"
            style="width: 100%"
            data-test="wizard-llm-provider"
          >
            <ElOption
              v-for="provider in providers"
              :key="provider.id"
              :label="`${provider.name} · ${provider.model}`"
              :value="provider.id"
            />
          </ElSelect>
        </div>

        <div class="rw-switch-row">
          <div>
            <div class="rw-switch-label">{{ t("eval.roundsExt.reuseGoldLabel") }}</div>
            <div class="sl-field__hint">{{ t("eval.roundsExt.reuseGoldHint") }}</div>
          </div>
          <ElSwitch v-model="reuseGoldLabels" data-test="wizard-reuse-gold" />
        </div>
      </template>

      <template v-else-if="step === 2">
        <section class="sl-card sl-stack" data-test="wizard-review">
          <h3 class="sl-card__title">{{ t("eval.roundWizard.reviewTitle") }}</h3>
          <div class="sl-stack">
            <span>{{ t("eval.roundWizard.projectLabel") }}: {{ selectedProject?.name ?? "—" }}</span>
            <span>{{ t("eval.roundWizard.nameLabel") }}: {{ name }}</span>
            <span>{{ t("eval.roundWizard.queryCountLabel") }}: {{ effectiveQueryCount }}</span>
            <span>{{ t("eval.roundWizard.modeLabel") }}: {{ modeLabel(mode) }} ({{ mode }})</span>
            <span>
              {{ t("eval.roundWizard.providerLabel") }}: {{
                selectedProvider ? `${selectedProvider.name} · ${selectedProvider.model}` : "—"
              }}
            </span>
          </div>
          <div class="rw-chip-list">
            <ElTag v-for="(q, idx) in effectivePreviewQueries" :key="`${q}-${idx}`" size="small">
              {{ q }}
            </ElTag>
          </div>
        </section>
      </template>

      <template v-else>
        <p class="sl-card__description">{{ t("eval.roundWizard.submitHint") }}</p>
        <div class="rw-switch-row">
          <span>{{ t("eval.roundWizard.preannotate") }}</span>
          <ElSwitch v-model="preannotate" :disabled="mode === 'human'" data-test="wizard-preannotate" />
        </div>
      </template>

      <p v-if="error" class="sl-form-error" role="alert" data-test="wizard-error">
        {{ error }}
      </p>
    </div>

    <template #footer>
      <ElButton @click="visible = false">{{ t("common.cancel") }}</ElButton>
      <ElButton v-if="step > 0" data-test="wizard-prev" @click="prev">
        {{ t("eval.roundWizard.prev") }}
      </ElButton>
      <ElButton v-if="step < 3" type="primary" data-test="wizard-next" @click="next">
        {{ t("eval.roundWizard.next") }}
      </ElButton>
      <ElButton
        v-else
        type="primary"
        :loading="submitting"
        data-test="wizard-submit"
        @click="submit"
      >
        {{ submitting ? t("eval.roundWizard.submitting") : t("eval.roundWizard.submit") }}
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.rw-source-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.rw-two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.rw-preview-card {
  border: 1px solid var(--line);
  background: var(--surface-raised);
  border-radius: var(--radius-sm);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.rw-preview-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.rw-chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.rw-mode-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 10px;
}
.rw-mode-card {
  text-align: left;
  padding: 12px 14px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--line-strong);
  background: var(--surface);
  cursor: pointer;
  transition: border-color var(--motion), background-color var(--motion), box-shadow var(--motion);
}
.rw-mode-card:hover {
  border-color: var(--accent);
  background: var(--surface-raised);
}
.rw-mode-card:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}
.rw-mode-card.is-active {
  border-color: var(--accent);
  background: var(--accent-soft);
  box-shadow: inset 0 0 0 1px var(--accent);
}
.rw-mode-card.is-active .rw-mode-title {
  color: var(--accent-on-tint);
}
.rw-mode-title {
  font-weight: 600;
  color: var(--text);
}
.rw-mode-code {
  font-size: 12px;
  color: var(--text-faint);
  font-family: var(--font-mono);
  margin-top: 2px;
}
.rw-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  background: var(--surface-raised);
  border-radius: var(--radius-sm);
}
.rw-switch-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}
</style>
