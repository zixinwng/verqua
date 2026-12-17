<script setup lang="ts">
import { ElButton, ElDialog, ElInput, ElStep, ElSteps } from "element-plus";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import {
  casesApi,
  evalApi,
  platformApi,
  type EvalProject,
  type LlmProvider,
  type QuerySet,
} from "../../api/client";
import { parseQueryBatch } from "../../utils/evalMetrics";

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    projects: EvalProject[];
    defaultProjectId?: string;
    clusterId?: string;
    prefillQueries?: string[];
    defaultName?: string;
  }>(),
  {
    defaultProjectId: "",
    clusterId: "",
    prefillQueries: () => [],
    defaultName: "",
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  created: [roundId: string];
}>();

const { t } = useI18n();
const router = useRouter();

const MODES = ["llm_cascade", "llm_panel", "llm_human", "human"] as const;
const STEP_KEYS = ["stepBasic", "stepMode", "stepReview", "stepSubmit"] as const;

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value),
});

const step = ref(0);
const projectId = ref("");
const name = ref("");
const rawQueries = ref("");
const mode = ref<(typeof MODES)[number]>("llm_cascade");
const llmProviderId = ref("");
const preannotate = ref(false);
const sourceMode = ref<"manual" | "connector">("manual");
const env = ref<"primary" | "staging">("primary");
const topK = ref(10);
const providers = ref<LlmProvider[]>([]);
const submitting = ref(false);
const error = ref("");
const querySets = ref<QuerySet[]>([]);
const selectedQuerySetId = ref("");
const querySetLoading = ref(false);

const parseResult = computed<{ queries: ReturnType<typeof parseQueryBatch>; error: boolean }>(() => {
  try {
    return { queries: parseQueryBatch(rawQueries.value), error: false };
  } catch {
    return { queries: [], error: true };
  }
});

const selectedProject = computed(
  () => props.projects.find((project) => project.id === projectId.value) ?? null,
);
const selectedProvider = computed(
  () => providers.value.find((provider) => provider.id === llmProviderId.value) ?? null,
);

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
  } catch {
    querySets.value = [];
  }
}

async function applyQuerySet() {
  const id = selectedQuerySetId.value;
  if (!id) return;
  querySetLoading.value = true;
  try {
    const detail = await platformApi.getQuerySet(id);
    rawQueries.value = JSON.stringify(
      detail.items.map((item) => ({
        query: item.query,
        ...(item.category ? { category: item.category } : {}),
        ...(item.daily_pv !== null ? { daily_pv: item.daily_pv } : {}),
      })),
      null,
      2,
    );
    if (!name.value.trim()) name.value = detail.item.name;
  } catch {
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
    }
    if (!name.value.trim() && cluster.title) {
      name.value = cluster.title;
    }
  } catch {
    // Cluster prefill is optional; the user can still enter queries manually.
  }
}

function applySample() {
  rawQueries.value = t("eval.roundWizard.sampleQueries");
}

function resetForm() {
  step.value = 0;
  projectId.value = props.defaultProjectId || "";
  name.value = props.defaultName || "";
  rawQueries.value = "";
  mode.value = "llm_cascade";
  llmProviderId.value = "";
  preannotate.value = false;
  selectedQuerySetId.value = "";
  querySets.value = [];
  error.value = "";
}

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      resetForm();
      if (props.prefillQueries.length > 0) {
        rawQueries.value = props.prefillQueries.join("\n");
      } else {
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
    const detail = await evalApi.createRound(projectId.value, {
      name: name.value.trim(),
      mode: mode.value,
      source_mode: sourceMode.value,
      ...(sourceMode.value === "connector" ? { env: env.value, top_k: topK.value } : {}),
      config,
      queries:
        sourceMode.value === "connector"
          ? parseResult.value.queries.map((entry) => entry.query)
          : parseResult.value.queries.map((entry) => ({
              query: entry.query,
              ...(entry.category !== undefined ? { category: entry.category } : {}),
              ...(entry.daily_pv !== undefined ? { daily_pv: entry.daily_pv } : {}),
              items: [],
            })),
    });
    const roundId = detail.round.id;
    if (preannotate.value) {
      try {
        await evalApi.preannotateRound(
          roundId,
          llmProviderId.value ? { llm_config_id: llmProviderId.value } : {},
        );
      } catch {
        // Round already exists; the detail page can retry pre-annotation.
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
    width="720px"
    :close-on-click-modal="false"
    data-test="round-wizard-dialog"
  >
    <div class="sl-stack">
      <ElSteps :active="step" finish-status="success" align-center>
        <ElStep v-for="(key, index) in STEP_KEYS" :key="key" :title="stepTitle(index)" />
      </ElSteps>

      <template v-if="step === 0">
        <div class="sl-form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("eval.roundWizard.project") }}</span>
            <select v-model="projectId" class="sl-select" data-test="wizard-project">
              <option value="">{{ t("eval.roundWizard.projectPlaceholder") }}</option>
              <option v-for="project in props.projects" :key="project.id" :value="project.id">
                {{ project.name }}
              </option>
            </select>
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("projectScope.sourceModeConnector") }} / {{ t("projectScope.sourceModeManual") }}</span>
            <select v-model="sourceMode" class="sl-select" data-test="wizard-source-mode">
              <option value="manual">{{ t("projectScope.sourceModeManual") }}</option>
              <option value="connector">{{ t("projectScope.sourceModeConnector") }}</option>
            </select>
          </label>
        </div>

        <div v-if="sourceMode === 'connector'" class="sl-form-grid" data-test="wizard-connector-options">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("projectScope.envPrimary") }}</span>
            <select v-model="env" class="sl-select" data-test="wizard-connector-env">
              <option value="primary">{{ t("projectScope.envPrimary") }}</option>
              <option value="staging">{{ t("projectScope.envStaging") }}</option>
            </select>
          </label>
          <label class="sl-field">
            <span class="sl-field__label">Top-K</span>
            <input v-model.number="topK" type="number" min="1" max="50" class="sl-input" data-test="wizard-connector-topk" />
          </label>
        </div>

        <ElInput
          v-model="name"
          :placeholder="t('eval.roundWizard.namePlaceholder')"
          data-test="wizard-name"
        >
          <template #prepend>{{ t("eval.roundWizard.name") }}</template>
        </ElInput>

        <div class="sl-form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("roundWizardExtra.querySetLabel") }}</span>
            <select
              v-model="selectedQuerySetId"
              class="sl-select"
              data-test="wizard-query-set"
              @change="applyQuerySet"
            >
              <option value="">{{ t("roundWizardExtra.querySetPlaceholder") }}</option>
              <option v-for="set in querySets" :key="set.id" :value="set.id">
                {{ set.name }} · v{{ set.version }} ({{ set.kind }})
              </option>
            </select>
          </label>
          <div class="sl-inline" style="align-items: flex-end">
            <ElButton size="small" data-test="wizard-preset-sample" @click="applySample">
              {{ t("eval.roundWizard.presetSample") }}
            </ElButton>
          </div>
        </div>

        <ElInput
          v-model="rawQueries"
          type="textarea"
          :rows="6"
          :placeholder="t('eval.roundWizard.queriesPlaceholder')"
          data-test="wizard-queries"
        />
        <span class="sl-field__hint" data-test="wizard-query-count">
          {{ t("eval.roundWizard.parsedCount", { count: parseResult.queries.length }) }}
        </span>
      </template>

      <template v-else-if="step === 1">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("eval.roundWizard.mode") }}</span>
          <select v-model="mode" class="sl-select" data-test="wizard-mode">
            <option v-for="item in MODES" :key="item" :value="item">
              {{ modeLabel(item) }} ({{ item }})
            </option>
          </select>
        </label>

        <label class="sl-field">
          <span class="sl-field__label">{{ t("eval.roundWizard.llmProvider") }}</span>
          <select v-model="llmProviderId" class="sl-select" data-test="wizard-llm-provider">
            <option value="">{{ t("eval.roundWizard.llmProviderPlaceholder") }}</option>
            <option v-for="provider in providers" :key="provider.id" :value="provider.id">
              {{ provider.name }} · {{ provider.model }}
            </option>
          </select>
        </label>
      </template>

      <template v-else-if="step === 2">
        <section class="sl-card sl-stack" data-test="wizard-review">
          <h3 class="sl-card__title">{{ t("eval.roundWizard.reviewTitle") }}</h3>
          <div class="sl-stack">
            <span>{{ t("eval.roundWizard.projectLabel") }}: {{ selectedProject?.name ?? "—" }}</span>
            <span>{{ t("eval.roundWizard.nameLabel") }}: {{ name }}</span>
            <span>
              {{ t("eval.roundWizard.queryCountLabel") }}: {{ parseResult.queries.length }}
            </span>
            <span>{{ t("eval.roundWizard.modeLabel") }}: {{ modeLabel(mode) }} ({{ mode }})</span>
            <span>
              {{ t("eval.roundWizard.providerLabel") }}: {{
                selectedProvider ? `${selectedProvider.name} · ${selectedProvider.model}` : "—"
              }}
            </span>
          </div>
          <div class="sl-stack">
            <span class="sl-field__label">{{ t("eval.roundWizard.queriesPreview") }}</span>
            <ul class="sl-stack" style="margin: 0; padding-left: 18px">
              <li v-for="(entry, index) in parseResult.queries.slice(0, 20)" :key="`${entry.query}-${index}`">
                {{ entry.query }}
              </li>
            </ul>
          </div>
        </section>
      </template>

      <template v-else>
        <p class="sl-card__description">{{ t("eval.roundWizard.submitHint") }}</p>
        <label class="sl-inline" style="gap: 8px">
          <input v-model="preannotate" type="checkbox" data-test="wizard-preannotate" />
          <span>{{ t("eval.roundWizard.preannotate") }}</span>
        </label>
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
