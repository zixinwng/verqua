<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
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

const props = defineProps<{
  modelValue: boolean;
  projectId: string;
  categories?: string[];
  queryTypes?: string[];
}>();

const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
  (e: "created", payload: { id: string; name: string }): void;
}>();

const { t } = useI18n();

const step = ref(0);
const previewing = ref(false);
const creating = ref(false);
const preview = ref<SamplingPreviewResult | null>(null);

const form = reactive({
  name: "",
  description: "",
  method: "stratified" as SamplingMethod,
  size: 10,
  seed: 42,
  filterQ: "",
  filterCategory: "",
  filterQueryType: "",
  minPv: undefined as number | undefined,
  maxPv: undefined as number | undefined,
  stratifyMode: "auto_quantile" as "auto_quantile" | "manual",
  manualHeadMin: 2000,
  manualMidMin: 500,
  quotas: { head: 2, mid: 2, tail: 2 } as Record<string, number>,
});

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      step.value = 0;
      preview.value = null;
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
  if (form.filterCategory) filters.category = form.filterCategory;
  if (form.filterQueryType) filters.query_type = form.filterQueryType;
  if (typeof form.minPv === "number") filters.min_pv = form.minPv;
  if (typeof form.maxPv === "number") filters.max_pv = form.maxPv;

  const spec: SamplingSpec = {
    method: form.method,
    seed: form.seed,
    ...(Object.keys(filters).length > 0 ? { filters } : {}),
  };
  if (form.method === "stratified") {
    spec.strata = {
      mode: form.stratifyMode,
      quota: { ...form.quotas },
      ...(form.stratifyMode === "manual"
        ? {
            boundaries: [
              { key: "head", min_freq: form.manualHeadMin },
              { key: "mid", min_freq: form.manualMidMin },
              { key: "tail", min_freq: 0 },
            ],
          }
        : {}),
    };
  } else {
    spec.size = form.size;
  }
  return spec;
}

async function runPreview() {
  if (!props.projectId) return;
  previewing.value = true;
  try {
    const res = await evalApi.previewQuerySetSampling(props.projectId, buildSpec());
    preview.value = res;
    if (form.method === "stratified") {
      const nextQuotas: Record<string, number> = {};
      for (const s of res.stats.strata) {
        const current = form.quotas[s.key];
        nextQuotas[s.key] =
          typeof current === "number" ? Math.min(current, s.population) : Math.min(2, s.population);
      }
      form.quotas = nextQuotas;
    }
  } catch (err) {
    ElMessage.error(
      err instanceof Error ? err.message : t("eval.querySetsExt.sampling.previewFailed"),
    );
  } finally {
    previewing.value = false;
  }
}

async function nextStep() {
  if (step.value === 1) {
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
      <ElForm label-position="top">
        <ElFormItem :label="t('eval.querySetsExt.librarySearch')">
          <ElInput v-model="form.filterQ" clearable />
        </ElFormItem>
        <div class="qssw-two-col">
          <ElFormItem :label="t('eval.querySetsExt.libraryCategory')">
            <ElSelect v-model="form.filterCategory" clearable style="width: 100%">
              <ElOption v-for="c in categories ?? []" :key="c" :label="c" :value="c" />
            </ElSelect>
          </ElFormItem>
          <ElFormItem :label="t('eval.querySetsExt.libraryType')">
            <ElSelect v-model="form.filterQueryType" clearable style="width: 100%">
              <ElOption v-for="qt in queryTypes ?? []" :key="qt" :label="qt" :value="qt" />
            </ElSelect>
          </ElFormItem>
        </div>
        <div class="qssw-two-col">
          <ElFormItem :label="t('eval.querySetsExt.libraryMinPv')">
            <ElInputNumber v-model="form.minPv" :min="0" style="width: 100%" />
          </ElFormItem>
          <ElFormItem :label="t('eval.querySetsExt.libraryMaxPv')">
            <ElInputNumber v-model="form.maxPv" :min="0" style="width: 100%" />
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
            />
            <span v-else>{{ row.quota }}</span>
          </template>
        </ElTableColumn>
      </ElTable>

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
      <ElButton v-if="step > 0" @click="step -= 1">{{ t("common.prev") }}</ElButton>
      <ElButton @click="emit('update:modelValue', false)">{{ t("common.cancel") }}</ElButton>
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
  border-radius: var(--vq-radius-md);
  border: 1px solid var(--vq-border);
  background: var(--vq-surface);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.qssw-method-card.is-active {
  border-color: var(--vq-accent);
  background: var(--vq-accent-soft);
}
.qssw-method-title {
  font-weight: 600;
  color: var(--vq-ink);
}
.qssw-method-desc {
  font-size: 12px;
  color: var(--vq-ink-muted);
  line-height: 1.45;
}
.qssw-stats-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
</style>
