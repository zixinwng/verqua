<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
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
  ElStep,
  ElSteps,
  ElTable,
  ElTableColumn,
  ElTag,
} from "element-plus";
import {
  evalApi,
  type SamplingMethod,
  type SamplingPreviewResult,
  type SamplingSpec,
} from "../../api/client";

interface SamplingInitialFilters {
  q?: string;
  category?: string | string[];
  query_type?: string | string[];
  min_pv?: number;
  max_pv?: number;
}

const props = defineProps<{
  modelValue: boolean;
  projectId: string;
  projectName?: string;
  libraryTotal?: number;
  categories?: string[];
  queryTypes?: string[];
  initialFilters?: SamplingInitialFilters;
}>();

const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
  (e: "created", payload: { id: string; name: string }): void;
  (e: "go-import"): void;
}>();

const { t } = useI18n();

const step = ref(0);
const previewing = ref(false);
const creating = ref(false);
const previewError = ref("");
const preview = ref<SamplingPreviewResult | null>(null);

const form = reactive({
  name: "",
  description: "",
  method: "stratified" as SamplingMethod,
  size: 10,
  seed: 42,
  filterQ: "",
  filterCategories: [] as string[],
  filterQueryTypes: [] as string[],
  minPv: undefined as number | undefined,
  maxPv: undefined as number | undefined,
  stratifyMode: "auto_quantile" as "auto_quantile" | "manual",
  manualHeadMin: 2000,
  manualMidMin: 500,
  quotas: { head: 2, mid: 2, tail: 2 } as Record<string, number>,
});

const DEFAULT_QUOTAS = () => ({ head: 2, mid: 2, tail: 2 });

function resetWizard() {
  step.value = 0;
  form.name = "";
  form.description = "";
  form.method = "stratified";
  form.size = 10;
  form.seed = 42;
  form.filterQ = "";
  form.filterCategories = [];
  form.filterQueryTypes = [];
  form.minPv = undefined;
  form.maxPv = undefined;
  form.stratifyMode = "auto_quantile";
  form.manualHeadMin = 2000;
  form.manualMidMin = 500;
  form.quotas = DEFAULT_QUOTAS();
  preview.value = null;
  previewError.value = "";
}

function normalizeFilterList(value: string | string[] | undefined): string[] {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function applyInitialFilters() {
  const filters = props.initialFilters;
  if (!filters) return;
  form.filterQ = filters.q?.trim() ?? "";
  form.filterCategories = normalizeFilterList(filters.category);
  form.filterQueryTypes = normalizeFilterList(filters.query_type);
  form.minPv =
    typeof filters.min_pv === "number" && Number.isFinite(filters.min_pv)
      ? filters.min_pv
      : undefined;
  form.maxPv =
    typeof filters.max_pv === "number" && Number.isFinite(filters.max_pv)
      ? filters.max_pv
      : undefined;
}

const hasActiveFilters = computed(() =>
  Boolean(
    form.filterQ.trim() ||
      form.filterCategories.length > 0 ||
      form.filterQueryTypes.length > 0 ||
      typeof form.minPv === "number" ||
      typeof form.maxPv === "number",
  ),
);

const activeFilterChips = computed<string[]>(() => {
  const chips: string[] = [];
  if (form.filterQ.trim()) {
    chips.push(t("eval.querySetsExt.sampling.filterChipQ", { value: form.filterQ.trim() }));
  }
  if (form.filterCategories.length > 0) {
    chips.push(
      t("eval.querySetsExt.sampling.filterChipCategory", {
        value: form.filterCategories.join("、"),
      }),
    );
  }
  if (form.filterQueryTypes.length > 0) {
    chips.push(
      t("eval.querySetsExt.sampling.filterChipType", {
        value: form.filterQueryTypes.join("、"),
      }),
    );
  }
  if (typeof form.minPv === "number") {
    chips.push(t("eval.querySetsExt.sampling.filterChipMinPv", { value: form.minPv }));
  }
  if (typeof form.maxPv === "number") {
    chips.push(t("eval.querySetsExt.sampling.filterChipMaxPv", { value: form.maxPv }));
  }
  return chips;
});

async function clearFiltersAndRetry() {
  form.filterQ = "";
  form.filterCategories = [];
  form.filterQueryTypes = [];
  form.minPv = undefined;
  form.maxPv = undefined;
  if (form.method === "stratified") {
    const entries = Object.values(form.quotas);
    if (entries.length === 0 || entries.every((v) => !Number.isFinite(Number(v)) || Number(v) <= 0)) {
      form.quotas = DEFAULT_QUOTAS();
    }
  }
  await runPreview();
}

watch(
  () => props.projectId,
  () => {
    resetWizard();
  },
);

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      resetWizard();
      applyInitialFilters();
    }
  },
);

const canGoNext = computed(() => {
  if (step.value === 2) return Boolean(preview.value && preview.value.estimated_size > 0);
  if (step.value === 3) return Boolean(form.name.trim());
  return true;
});

function buildSpec(): SamplingSpec {
  const filters: NonNullable<SamplingSpec["filters"]> = {};
  if (form.filterQ.trim()) filters.q = form.filterQ.trim();
  if (form.filterCategories.length > 0) filters.category = [...form.filterCategories];
  if (form.filterQueryTypes.length > 0) filters.query_type = [...form.filterQueryTypes];
  if (typeof form.minPv === "number") filters.min_pv = form.minPv;
  if (typeof form.maxPv === "number") filters.max_pv = form.maxPv;

  const spec: SamplingSpec = {
    method: form.method,
    seed: form.seed,
    ...(Object.keys(filters).length > 0 ? { filters } : {}),
  };
  if (form.method === "stratified") {
    const safeQuotas: Record<string, number> = {};
    for (const [k, v] of Object.entries(form.quotas)) {
      const n = Number(v);
      safeQuotas[k] = Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0;
    }
    const safeHeadMin = Number.isFinite(form.manualHeadMin) ? form.manualHeadMin : 2000;
    const safeMidMin = Number.isFinite(form.manualMidMin) ? form.manualMidMin : 500;
    spec.strata = {
      mode: form.stratifyMode,
      quota: safeQuotas,
      ...(form.stratifyMode === "manual"
        ? {
            boundaries: [
              { key: "head", min_freq: safeHeadMin },
              { key: "mid", min_freq: safeMidMin },
              { key: "tail", min_freq: 0 },
            ],
          }
        : {}),
    };
  } else {
    spec.size = Math.max(1, Math.trunc(Number(form.size) || 1));
  }
  return spec;
}

function onQuotaChange() {
  if (previewing.value) return;
  void runPreview();
}

async function runPreview() {
  if (!props.projectId) return;
  previewing.value = true;
  previewError.value = "";
  try {
    const res = await evalApi.previewQuerySetSampling(props.projectId, buildSpec());
    preview.value = res;
    if (form.method === "stratified") {
      const nextQuotas: Record<string, number> = {};
      let changed = Object.keys(form.quotas).length !== res.stats.strata.length;
      for (const s of res.stats.strata) {
        const nextVal = Math.max(0, Math.min(s.quota, s.population));
        nextQuotas[s.key] = nextVal;
        if (form.quotas[s.key] !== nextVal) changed = true;
      }
      if (changed) form.quotas = nextQuotas;
    }
  } catch (err) {
    preview.value = null;
    const message =
      err instanceof Error ? err.message : t("eval.querySetsExt.sampling.previewFailed");
    previewError.value = message;
    ElMessage.error(message);
  } finally {
    previewing.value = false;
  }
}

async function nextStep() {
  if (step.value === 1) {
    if (form.method === "stratified") {
      const entries = Object.values(form.quotas);
      if (entries.length === 0 || entries.every((v) => !Number.isFinite(Number(v)) || Number(v) <= 0)) {
        form.quotas = DEFAULT_QUOTAS();
      }
    }
    step.value = 2;
    await runPreview();
    return;
  }
  if (step.value < 3) {
    step.value += 1;
  }
}

async function submit() {
  if (!form.name.trim()) return;
  creating.value = true;
  try {
    const res = await evalApi.createSampledQuerySet(props.projectId, {
      name: form.name.trim(),
      description: form.description.trim() || null,
      kind: "custom",
      spec: buildSpec(),
    });
    ElMessage.success(t("eval.querySetsExt.sampling.created"));
    emit("created", { id: res.item.id, name: res.item.name });
    emit("update:modelValue", false);
  } catch (err) {
    ElMessage.error(
      err instanceof Error ? err.message : t("eval.querySetsExt.sampling.createFailed"),
    );
  } finally {
    creating.value = false;
  }
}
</script>

<template>
  <ElDialog
    :model-value="modelValue"
    :title="t('eval.querySetsExt.sampling.title')"
    width="760px"
    data-test="query-set-sampling-wizard"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <ElSteps :active="step" finish-status="success" simple class="qssw-steps">
      <ElStep :title="t('eval.querySetsExt.sampling.stepFilters')" />
      <ElStep :title="t('eval.querySetsExt.sampling.stepMethod')" />
      <ElStep :title="t('eval.querySetsExt.sampling.stepPreview')" />
      <ElStep :title="t('eval.querySetsExt.sampling.stepConfirm')" />
    </ElSteps>

    <div v-if="step === 0" class="qssw-body">
      <ElAlert
        v-if="props.libraryTotal === 0"
        type="warning"
        :title="t('eval.querySetsExt.sampling.emptyLibraryHint', { project: props.projectName || props.projectId })"
        show-icon
        :closable="false"
        style="margin-bottom: 14px"
        data-test="sampling-empty-library-alert"
      >
        <ElButton size="small" type="primary" plain style="margin-top: 8px" @click="emit('go-import')">
          {{ t("eval.querySetsExt.sampling.goImportBtn") }}
        </ElButton>
      </ElAlert>
      <ElAlert
        v-else-if="typeof props.libraryTotal === 'number' && props.libraryTotal > 0"
        type="info"
        :title="t('eval.querySetsExt.sampling.libraryCountHint', { project: props.projectName || props.projectId, count: props.libraryTotal })"
        show-icon
        :closable="false"
        style="margin-bottom: 14px"
      />
      <ElForm label-position="top">
        <ElFormItem :label="t('eval.querySetsExt.sampling.filterQueryLabel')">
          <ElInput
            v-model="form.filterQ"
            clearable
            autocomplete="off"
            :placeholder="t('eval.querySetsExt.sampling.searchFilterPlaceholder')"
          />
        </ElFormItem>
        <div class="qssw-two-col">
          <ElFormItem :label="t('eval.querySetsExt.libraryCategory')">
            <ElSelect
              v-model="form.filterCategories"
              multiple
              clearable
              collapse-tags
              collapse-tags-tooltip
              :placeholder="t('eval.querySetsExt.sampling.unlimitedPlaceholder')"
              style="width: 100%"
            >
              <ElOption v-for="c in categories ?? []" :key="c" :label="c" :value="c" />
            </ElSelect>
          </ElFormItem>
          <ElFormItem :label="t('eval.querySetsExt.libraryType')">
            <ElSelect
              v-model="form.filterQueryTypes"
              multiple
              clearable
              collapse-tags
              collapse-tags-tooltip
              :placeholder="t('eval.querySetsExt.sampling.unlimitedPlaceholder')"
              style="width: 100%"
            >
              <ElOption v-for="qt in queryTypes ?? []" :key="qt" :label="qt" :value="qt" />
            </ElSelect>
          </ElFormItem>
        </div>
        <div class="qssw-two-col">
          <ElFormItem :label="t('eval.querySetsExt.libraryMinPv')">
            <ElInputNumber
              v-model="form.minPv"
              :min="0"
              :value-on-clear="null"
              :placeholder="t('eval.querySetsExt.sampling.unlimitedPlaceholder')"
              style="width: 100%"
            />
          </ElFormItem>
          <ElFormItem :label="t('eval.querySetsExt.libraryMaxPv')">
            <ElInputNumber
              v-model="form.maxPv"
              :min="0"
              :value-on-clear="null"
              :placeholder="t('eval.querySetsExt.sampling.unlimitedPlaceholder')"
              style="width: 100%"
            />
          </ElFormItem>
        </div>
      </ElForm>
    </div>

    <div v-else-if="step === 1" class="qssw-body">
      <div class="qssw-method-cards">
        <button
          v-for="m in [
            { id: 'random', title: t('eval.querySetsExt.sampling.methodRandom'), desc: t('eval.querySetsExt.sampling.methodRandomDesc') },
            { id: 'stratified', title: t('eval.querySetsExt.sampling.methodStratified'), desc: t('eval.querySetsExt.sampling.methodStratifiedDesc') },
            { id: 'pps', title: t('eval.querySetsExt.sampling.methodPps'), desc: t('eval.querySetsExt.sampling.methodPpsDesc') },
          ]"
          :key="m.id"
          type="button"
          class="qssw-method-card"
          :class="{ 'is-active': form.method === m.id }"
          :data-test="`sampling-method-${m.id}`"
          @click="form.method = m.id as SamplingMethod"
        >
          <div class="qssw-method-title">{{ m.title }}</div>
          <div class="qssw-method-desc">{{ m.desc }}</div>
        </button>
      </div>

      <ElForm label-position="top" style="margin-top: 16px">
        <ElFormItem v-if="form.method !== 'stratified'" :label="t('eval.querySetsExt.sampling.totalSize')">
          <ElInputNumber v-model="form.size" :min="1" :max="50000" />
        </ElFormItem>
        <template v-else>
          <ElFormItem>
            <ElRadioGroup v-model="form.stratifyMode">
              <ElRadioButton value="auto_quantile">
                {{ t("eval.querySetsExt.sampling.stratifyAuto") }}
              </ElRadioButton>
              <ElRadioButton value="manual">
                {{ t("eval.querySetsExt.sampling.stratifyManual") }}
              </ElRadioButton>
            </ElRadioGroup>
          </ElFormItem>
          <div v-if="form.stratifyMode === 'manual'" class="qssw-two-col">
            <ElFormItem :label="t('eval.querySetsExt.sampling.headMinPv')">
              <ElInputNumber v-model="form.manualHeadMin" :min="1" />
            </ElFormItem>
            <ElFormItem :label="t('eval.querySetsExt.sampling.midMinPv')">
              <ElInputNumber v-model="form.manualMidMin" :min="1" />
            </ElFormItem>
          </div>
        </template>
      </ElForm>
    </div>

    <div v-else-if="step === 2" class="qssw-body">
      <div class="qssw-stats-row">
        <ElTag type="info">
          {{ t("eval.querySetsExt.sampling.frameSize", { count: preview?.stats.frameSize ?? 0 }) }}
        </ElTag>
        <ElTag type="success">
          {{ t("eval.querySetsExt.sampling.estimatedSize", { count: preview?.estimated_size ?? 0 }) }}
        </ElTag>
        <ElTag v-if="(preview?.stats.excludedNullFrequency ?? 0) > 0" type="warning">
          {{ t("eval.querySetsExt.sampling.excludedNullPv", { count: preview?.stats.excludedNullFrequency ?? 0 }) }}
        </ElTag>
        <ElButton size="small" :loading="previewing" @click="runPreview">
          {{ t("eval.querySetsExt.sampling.previewBtn") }}
        </ElButton>
      </div>

      <div v-if="activeFilterChips.length > 0" class="qssw-active-filters" data-test="sampling-active-filters">
        <span class="qssw-active-filters__label">{{ t("eval.querySetsExt.sampling.activeFiltersLabel") }}</span>
        <ElTag v-for="chip in activeFilterChips" :key="chip" size="small" type="info">
          {{ chip }}
        </ElTag>
        <ElButton link type="primary" size="small" @click="clearFiltersAndRetry">
          {{ t("eval.querySetsExt.sampling.clearFiltersBtn") }}
        </ElButton>
      </div>

      <ElAlert
        v-if="previewError"
        type="error"
        :title="previewError"
        show-icon
        :closable="false"
        style="margin-top: 12px"
      />

      <ElTable
        v-if="preview && preview.stats.strata.length > 0"
        :data="preview.stats.strata"
        size="small"
        style="margin-top: 12px"
      >
        <ElTableColumn prop="key" :label="t('eval.querySetsExt.sampling.stratumCol')" />
        <ElTableColumn prop="population" :label="t('eval.querySetsExt.sampling.populationCol')" />
        <ElTableColumn :label="t('eval.querySetsExt.sampling.quotaCol')" width="160">
          <template #default="{ row }">
            <ElInputNumber
              v-if="form.method === 'stratified'"
              v-model="form.quotas[row.key]"
              :min="0"
              :max="row.population"
              size="small"
              @change="onQuotaChange"
            />
            <span v-else>{{ row.quota }}</span>
          </template>
        </ElTableColumn>
      </ElTable>

      <ElAlert
        v-if="!previewError && preview && preview.estimated_size === 0"
        type="warning"
        :title="
          preview.stats.frameSize === 0
            ? hasActiveFilters
              ? t('eval.querySetsExt.sampling.emptyFilterHint')
              : t('eval.querySetsExt.sampling.emptyLibraryHint', { project: props.projectName || props.projectId })
            : t('eval.querySetsExt.sampling.zeroQuotaHint', { count: preview.stats.frameSize })
        "
        show-icon
        :closable="false"
        style="margin-top: 12px"
        data-test="sampling-zero-alert"
      >
        <ElButton
          v-if="preview.stats.frameSize === 0 && !hasActiveFilters"
          size="small"
          type="primary"
          plain
          style="margin-top: 8px"
          @click="emit('go-import')"
        >
          {{ t("eval.querySetsExt.sampling.goImportBtn") }}
        </ElButton>
        <ElButton
          v-else-if="preview.stats.frameSize === 0 && hasActiveFilters"
          size="small"
          type="primary"
          plain
          style="margin-top: 8px"
          data-test="sampling-clear-filters-btn"
          @click="clearFiltersAndRetry"
        >
          {{ t("eval.querySetsExt.sampling.clearFiltersBtn") }}
        </ElButton>
      </ElAlert>

      <ElTable
        v-if="preview && preview.preview_items.length > 0"
        :data="preview.preview_items"
        size="small"
        style="margin-top: 12px"
      >
        <ElTableColumn prop="query" :label="t('eval.workbench.queryLabel')" />
        <ElTableColumn prop="category" :label="t('eval.workbench.categoryLabel')" width="130" />
        <ElTableColumn prop="daily_pv" label="PV" width="90" />
        <ElTableColumn prop="stratum" :label="t('eval.querySetsExt.sampling.stratumCol')" width="90" />
      </ElTable>
    </div>

    <div v-else class="qssw-body">
      <ElForm label-position="top">
        <ElFormItem :label="t('eval.querySetsExt.sampling.nameLabel')" required>
          <ElInput v-model="form.name" data-test="sampling-name-input" />
        </ElFormItem>
        <ElFormItem :label="t('eval.querySetsExt.sampling.descLabel')">
          <ElInput v-model="form.description" type="textarea" :rows="2" />
        </ElFormItem>
        <ElFormItem :label="t('eval.querySetsExt.sampling.seedLabel')">
          <ElInputNumber v-model="form.seed" :min="0" />
        </ElFormItem>
      </ElForm>
    </div>

    <template #footer>
      <ElButton @click="emit('update:modelValue', false)">{{ t("common.cancel") }}</ElButton>
      <ElButton v-if="step > 0" @click="step -= 1">{{ t("common.prev") }}</ElButton>
      <ElButton v-if="step < 3" type="primary" :disabled="!canGoNext" data-test="sampling-next-btn" @click="nextStep">
        {{ t("common.next") }}
      </ElButton>
      <ElButton
        v-else
        type="primary"
        :loading="creating"
        :disabled="!form.name.trim()"
        data-test="sampling-create-btn"
        @click="submit"
      >
        {{ t("eval.querySetsExt.sampling.createBtn") }}
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.qssw-steps {
  margin-bottom: 18px;
}
.qssw-steps :deep(.el-step__title) {
  white-space: nowrap;
}
.qssw-active-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
}
.qssw-active-filters__label {
  font-size: 12px;
  color: var(--text-faint);
}
.qssw-body {
  min-height: 240px;
}
.qssw-two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.qssw-method-cards {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;
}
.qssw-method-card {
  text-align: left;
  padding: 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--line-strong);
  background: var(--surface);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 6px;
  transition: border-color var(--motion), background-color var(--motion), box-shadow var(--motion);
}
.qssw-method-card:hover {
  border-color: var(--accent);
  background: var(--surface-raised);
}
.qssw-method-card:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}
.qssw-method-card.is-active {
  border-color: var(--accent);
  background: var(--accent-soft);
  box-shadow: inset 0 0 0 1px var(--accent);
}
.qssw-method-card.is-active .qssw-method-title {
  color: var(--accent-on-tint);
}
.qssw-method-title {
  font-weight: 600;
  color: var(--text);
}
.qssw-method-desc {
  font-size: 12px;
  color: var(--text-faint);
  line-height: 1.45;
}
.qssw-stats-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
</style>
