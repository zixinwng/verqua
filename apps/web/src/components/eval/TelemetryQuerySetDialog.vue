<script setup lang="ts">
import {
  ElAlert,
  ElButton,
  ElDatePicker,
  ElDialog,
  ElInput,
  ElInputNumber,
  ElOption,
  ElRadioButton,
  ElRadioGroup,
  ElSelect,
  ElTable,
  ElTableColumn,
  ElTag,
} from "element-plus";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  casesApi,
  evalApi,
  type CaseCluster,
  type TelemetryQuerySetCreateResult,
  type TelemetryQuerySetPreset,
  type TelemetryQuerySetPreview,
  type QuerySetKind,
} from "../../api/client";
import { formatTime } from "../../utils/format";

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    projectId: string;
    clusterId?: string;
    clusterTitle?: string;
    defaultName?: string;
  }>(),
  {
    clusterId: "",
    clusterTitle: "",
    defaultName: "",
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  created: [payload: TelemetryQuerySetCreateResult];
}>();

const { t } = useI18n();

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value),
});

const PRESETS: TelemetryQuerySetPreset[] = ["top_pv", "zero_result", "low_ctr"];
const WINDOWS = ["7", "14", "30", "custom"] as const;
type WindowMode = (typeof WINDOWS)[number];

const windowMode = ref<WindowMode>("7");
const dateRange = ref<[Date, Date] | null>(null);
const preset = ref<TelemetryQuerySetPreset>("top_pv");
const limit = ref(100);
const minPv = ref(1);
const zeroRatePct = ref(30);
const maxCtrPct = ref(5);
const clusterId = ref("");
const clusters = ref<CaseCluster[]>([]);
const name = ref("");
const description = ref("");
const previewLoading = ref(false);
const saving = ref(false);
const error = ref("");
const preview = ref<TelemetryQuerySetPreview | null>(null);
let nameEdited = false;

const showClusterSelect = computed(() => !props.clusterId && clusters.value.length > 0);
const canSave = computed(
  () =>
    Boolean(props.projectId) &&
    name.value.trim().length > 0 &&
    preview.value !== null &&
    preview.value.known &&
    preview.value.items.length > 0 &&
    !saving.value,
);

function startOfUtcDay(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}

function resolveWindow(): { from: string; to: string } | null {
  if (windowMode.value === "custom") {
    if (!dateRange.value || dateRange.value.length !== 2) return null;
    const from = dateRange.value[0];
    const to = dateRange.value[1];
    if (!(from instanceof Date) || !(to instanceof Date)) return null;
    if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime())) return null;
    return { from: from.toISOString(), to: to.toISOString() };
  }
  const days = Number(windowMode.value);
  const today = startOfUtcDay(new Date());
  const from = new Date(today.getTime() - (days - 1) * 86_400_000);
  const to = new Date(today.getTime() + 86_400_000);
  return { from: from.toISOString(), to: to.toISOString() };
}

function suggestedName(): string {
  if (props.defaultName.trim()) return props.defaultName.trim();
  const label =
    windowMode.value === "custom"
      ? t("eval.telemetryQuerySet.windowCustomShort")
      : t("eval.telemetryQuerySet.windowDaysShort", { days: windowMode.value });
  return t("eval.telemetryQuerySet.defaultName", {
    preset: t(`eval.telemetryQuerySet.presets.${preset.value}`),
    window: label,
  });
}

function resetForm() {
  windowMode.value = "7";
  dateRange.value = null;
  preset.value = "top_pv";
  limit.value = 100;
  minPv.value = 1;
  zeroRatePct.value = 30;
  maxCtrPct.value = 5;
  clusterId.value = props.clusterId;
  description.value = "";
  name.value = suggestedName();
  nameEdited = Boolean(props.defaultName.trim());
  preview.value = null;
  error.value = "";
}

async function loadClusters() {
  if (!props.projectId || props.clusterId) {
    clusters.value = [];
    return;
  }
  try {
    clusters.value = await casesApi.listClusters({
      project_id: props.projectId,
      limit: 100,
    });
  } catch {
    clusters.value = [];
  }
}

function buildRequest() {
  const window = resolveWindow();
  if (!window) return null;
  const body = {
    from: window.from,
    to: window.to,
    granularity: "day" as const,
    preset: preset.value,
    limit: limit.value,
    min_pv: minPv.value,
    ...(preset.value === "zero_result"
      ? { min_zero_result_rate: zeroRatePct.value / 100 }
      : {}),
    ...(preset.value === "low_ctr" ? { max_ctr: maxCtrPct.value / 100 } : {}),
    ...(clusterId.value.trim() ? { cluster_id: clusterId.value.trim() } : {}),
  };
  return body;
}

async function runPreview() {
  error.value = "";
  if (!props.projectId) {
    error.value = t("eval.telemetryQuerySet.projectRequired");
    return;
  }
  const request = buildRequest();
  if (!request) {
    error.value = t("eval.telemetryQuerySet.windowRequired");
    return;
  }
  previewLoading.value = true;
  try {
    preview.value = await evalApi.previewTelemetryQuerySet(props.projectId, request);
    if (!nameEdited) name.value = suggestedName();
  } catch {
    preview.value = null;
    error.value = t("eval.telemetryQuerySet.previewFailed");
  } finally {
    previewLoading.value = false;
  }
}

async function save() {
  error.value = "";
  if (!name.value.trim()) {
    error.value = t("eval.telemetryQuerySet.nameRequired");
    return;
  }
  const request = buildRequest();
  if (!request) {
    error.value = t("eval.telemetryQuerySet.windowRequired");
    return;
  }
  const kindMap: Record<TelemetryQuerySetPreset, QuerySetKind> = {
    top_pv: "head",
    zero_result: "zero_result",
    low_ctr: "regression",
  };
  saving.value = true;
  try {
    const created = await evalApi.createTelemetryQuerySet(props.projectId, {
      ...request,
      name: name.value.trim(),
      kind: kindMap[preset.value],
      ...(description.value.trim() ? { description: description.value.trim() } : {}),
    });
    emit("created", created);
    visible.value = false;
  } catch {
    error.value = t("eval.telemetryQuerySet.saveFailed");
  } finally {
    saving.value = false;
  }
}

function onPresetChange() {
  preview.value = null;
  error.value = "";
  if (!nameEdited) name.value = suggestedName();
}

function onWindowChange() {
  preview.value = null;
  error.value = "";
  if (!nameEdited) name.value = suggestedName();
}

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return;
    resetForm();
    void loadClusters();
  },
  { immediate: true },
);

watch(
  () => props.clusterId,
  (value) => {
    if (props.modelValue && value) clusterId.value = value;
  },
);
</script>

<template>
  <ElDialog
    v-model="visible"
    :title="t('eval.telemetryQuerySet.title')"
    width="860px"
    :close-on-click-modal="false"
    data-test="telemetry-query-set-dialog"
  >
    <div class="sl-stack" data-test="telemetry-query-set-body">
      <p class="sl-card__description">{{ t("eval.telemetryQuerySet.hint") }}</p>

      <div class="tq-grid">
        <div class="sl-field">
          <span class="sl-field__label">{{ t("eval.telemetryQuerySet.windowLabel") }}</span>
          <ElSelect
            :placeholder="t('common.ph.window')"
            v-model="windowMode"
            style="width: 100%"
            data-test="telemetry-query-set-window"
            @change="onWindowChange"
          >
            <ElOption
              v-for="mode in WINDOWS"
              :key="mode"
              :value="mode"
              :label="
                mode === 'custom'
                  ? t('eval.telemetryQuerySet.windowCustom')
                  : t('eval.telemetryQuerySet.windowDays', { days: mode })
              "
            />
          </ElSelect>
        </div>
        <div v-if="windowMode === 'custom'" class="sl-field">
          <span class="sl-field__label">{{ t("eval.telemetryQuerySet.rangeLabel") }}</span>
          <ElDatePicker
            v-model="dateRange"
            type="datetimerange"
            style="width: 100%"
            :start-placeholder="t('eval.telemetryQuerySet.rangeStart')"
            :end-placeholder="t('eval.telemetryQuerySet.rangeEnd')"
            data-test="telemetry-query-set-range"
            @change="onWindowChange"
          />
        </div>
        <div class="sl-field">
          <span class="sl-field__label">{{ t("eval.telemetryQuerySet.presetLabel") }}</span>
          <ElRadioGroup
            v-model="preset"
            data-test="telemetry-query-set-preset"
            @change="onPresetChange"
          >
            <ElRadioButton
              v-for="item in PRESETS"
              :key="item"
              :value="item"
              :data-test="`telemetry-preset-${item}`"
            >
              {{ t(`eval.telemetryQuerySet.presets.${item}`) }}
            </ElRadioButton>
          </ElRadioGroup>
        </div>
        <div class="sl-field">
          <span class="sl-field__label">{{ t("eval.telemetryQuerySet.limitLabel") }}</span>
          <ElInputNumber
            v-model="limit"
            :min="1"
            :max="500"
            style="width: 100%"
            data-test="telemetry-query-set-limit"
          />
        </div>
        <div class="sl-field">
          <span class="sl-field__label">{{ t("eval.telemetryQuerySet.minPvLabel") }}</span>
          <ElInputNumber
            v-model="minPv"
            :min="0"
            style="width: 100%"
            data-test="telemetry-query-set-min-pv"
          />
        </div>
        <div v-if="preset === 'zero_result'" class="sl-field">
          <span class="sl-field__label">{{ t("eval.telemetryQuerySet.zeroRateLabel") }}</span>
          <ElInputNumber
            v-model="zeroRatePct"
            :min="0"
            :max="100"
            :step="5"
            style="width: 100%"
            data-test="telemetry-query-set-zero-rate"
          />
        </div>
        <div v-if="preset === 'low_ctr'" class="sl-field">
          <span class="sl-field__label">{{ t("eval.telemetryQuerySet.maxCtrLabel") }}</span>
          <ElInputNumber
            v-model="maxCtrPct"
            :min="0"
            :max="100"
            :step="1"
            style="width: 100%"
            data-test="telemetry-query-set-max-ctr"
          />
        </div>
        <div v-if="showClusterSelect" class="sl-field">
          <span class="sl-field__label">{{ t("eval.telemetryQuerySet.clusterLabel") }}</span>
          <ElSelect
            v-model="clusterId"
            clearable
            filterable
            style="width: 100%"
            :placeholder="t('eval.telemetryQuerySet.clusterPlaceholder')"
            data-test="telemetry-query-set-cluster"
            @change="preview = null"
          >
            <ElOption
              v-for="cluster in clusters"
              :key="cluster.cluster_id"
              :value="cluster.cluster_id"
              :label="`${cluster.title} (${cluster.cluster_id})`"
            />
          </ElSelect>
        </div>
        <div v-else-if="clusterId" class="sl-field">
          <span class="sl-field__label">{{ t("eval.telemetryQuerySet.clusterLabel") }}</span>
          <ElTag size="small" type="info" data-test="telemetry-query-set-cluster-chip">
            {{ clusterTitle || clusterId }}
          </ElTag>
        </div>
      </div>

      <div class="sl-inline">
        <ElButton
          type="primary"
          plain
          :loading="previewLoading"
          data-test="telemetry-query-set-preview"
          @click="runPreview"
        >
          {{
            previewLoading
              ? t("eval.telemetryQuerySet.previewing")
              : t("eval.telemetryQuerySet.previewAction")
          }}
        </ElButton>
      </div>

      <p v-if="error" class="sl-form-error" role="alert" data-test="telemetry-query-set-error">
        {{ error }}
      </p>

      <template v-if="preview">
        <div class="sl-inline" style="flex-wrap: wrap; gap: 8px" data-test="telemetry-query-set-provenance">
          <ElTag size="small" type="info">
            {{
              t("eval.telemetryQuerySet.provenanceSources", {
                sources:
                  preview.provenance.sources.length > 0
                    ? preview.provenance.sources.join(", ")
                    : "—",
              })
            }}
          </ElTag>
          <ElTag size="small" type="info">
            {{
              t("eval.telemetryQuerySet.provenanceUpdated", {
                time: preview.provenance.updated_at
                  ? formatTime(preview.provenance.updated_at)
                  : "—",
              })
            }}
          </ElTag>
          <ElTag size="small" type="info">
            {{ t("eval.telemetryQuerySet.knownTotal", { count: preview.total_known }) }}
          </ElTag>
          <ElTag v-if="preview.unknown_count > 0" size="small" type="warning">
            {{ t("eval.telemetryQuerySet.unknownCount", { count: preview.unknown_count }) }}
          </ElTag>
          <ElTag v-if="preview.cluster" size="small" type="success">
            {{ t("eval.telemetryQuerySet.clusterScoped", { title: preview.cluster.title }) }}
          </ElTag>
        </div>

        <ElAlert
          v-if="!preview.known"
          type="warning"
          :title="t('eval.telemetryQuerySet.noDataTitle')"
          :description="t('eval.telemetryQuerySet.noDataDesc')"
          :closable="false"
          show-icon
          data-test="telemetry-query-set-no-data"
        />
        <ElAlert
          v-else-if="preview.items.length === 0"
          type="info"
          :title="t('eval.telemetryQuerySet.filteredEmptyTitle')"
          :description="t('eval.telemetryQuerySet.filteredEmptyDesc')"
          :closable="false"
          show-icon
          data-test="telemetry-query-set-filtered-empty"
        />
        <ElTable
          v-else
          :data="preview.items"
          size="small"
          max-height="280"
          data-test="telemetry-query-set-preview-table"
        >
          <ElTableColumn prop="query" :label="t('eval.telemetryQuerySet.colQuery')" min-width="150" />
          <ElTableColumn :label="t('eval.telemetryQuerySet.colWindowPv')" width="100">
            <template #default="{ row }">{{ row.window_pv }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('eval.telemetryQuerySet.colDailyPv')" width="100">
            <template #default="{ row }">{{ row.daily_pv }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('eval.telemetryQuerySet.colZeroRate')" width="110">
            <template #default="{ row }">{{ (row.zero_result_rate * 100).toFixed(1) }}%</template>
          </ElTableColumn>
          <ElTableColumn :label="t('eval.telemetryQuerySet.colCtr')" width="90">
            <template #default="{ row }">{{ (row.ctr * 100).toFixed(1) }}%</template>
          </ElTableColumn>
          <ElTableColumn :label="t('eval.telemetryQuerySet.colCvr')" width="90">
            <template #default="{ row }">{{ (row.cvr * 100).toFixed(1) }}%</template>
          </ElTableColumn>
          <ElTableColumn :label="t('eval.telemetryQuerySet.colSource')" min-width="130">
            <template #default="{ row }">
              <span>{{ row.source }}</span>
              <span v-if="row.provenance?.updated_at" class="sl-field__hint">
                · {{ formatTime(row.provenance.updated_at) }}
              </span>
            </template>
          </ElTableColumn>
        </ElTable>
      </template>

      <div class="tq-grid">
        <div class="sl-field">
          <span class="sl-field__label">{{ t("eval.telemetryQuerySet.nameLabel") }}</span>
          <ElInput
            v-model="name"
            :placeholder="t('eval.telemetryQuerySet.namePlaceholder')"
            data-test="telemetry-query-set-name"
            @input="nameEdited = true"
          />
        </div>
        <div class="sl-field">
          <span class="sl-field__label">{{ t("eval.telemetryQuerySet.descriptionLabel") }}</span>
          <ElInput
            v-model="description"
            :placeholder="t('eval.telemetryQuerySet.descriptionPlaceholder')"
            data-test="telemetry-query-set-description"
          />
        </div>
      </div>
    </div>
    <template #footer>
      <ElButton @click="visible = false">{{ t("common.cancel") }}</ElButton>
      <ElButton
        type="primary"
        :loading="saving"
        :disabled="!canSave"
        data-test="telemetry-query-set-save"
        @click="save"
      >
        {{
          saving
            ? t("eval.telemetryQuerySet.saving")
            : t("eval.telemetryQuerySet.saveAction")
        }}
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.tq-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
@media (max-width: 720px) {
  .tq-grid {
    grid-template-columns: 1fr;
  }
}
</style>
