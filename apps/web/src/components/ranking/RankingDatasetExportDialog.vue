<script setup lang="ts">
import {
  ElAlert,
  ElButton,
  ElDialog,
  ElInput,
  ElMessage,
  ElOption,
  ElSelect,
  ElSwitch,
} from "element-plus";
import { ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  rankingApi,
  type RankingDatasetStats,
  type RankingObjectivePreset,
} from "../../api/ranking";

const props = defineProps<{
  modelValue: boolean;
  projectId: string;
  initialClusterId?: string;
}>();

const emit = defineEmits<{
  (event: "update:modelValue", value: boolean): void;
}>();

const { t } = useI18n();

const format = ref<"parquet" | "jsonl">("parquet");
const days = ref(30);
const objectivePreset = ref<RankingObjectivePreset>("gmv");
const positionDebiasing = ref(true);
const includeGoldLabels = ref(true);
const clusterId = ref("");
const exporting = ref(false);
const healthStats = ref<RankingDatasetStats | null>(null);
const healthLoading = ref(false);
const healthError = ref("");

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      clusterId.value = props.initialClusterId ?? "";
      healthStats.value = null;
      healthError.value = "";
      void loadHealth();
    }
  },
  { immediate: true },
);

async function loadHealth() {
  if (!props.projectId) return;
  healthLoading.value = true;
  healthError.value = "";
  try {
    const res = await rankingApi.checkDatasetHealth(props.projectId, {
      days: days.value,
      objective_preset: objectivePreset.value,
      position_debiasing: positionDebiasing.value,
      include_gold_labels: includeGoldLabels.value,
      cluster_id: clusterId.value.trim() || null,
    });
    healthStats.value = res.stats;
  } catch {
    healthStats.value = null;
    healthError.value = t("rankingModels.exportDialog.healthFailed");
  } finally {
    healthLoading.value = false;
  }
}

async function doExport() {
  if (!props.projectId) return;
  exporting.value = true;
  try {
    const blob = await rankingApi.downloadDataset(props.projectId, {
      format: format.value,
      days: days.value,
      objective_preset: objectivePreset.value,
      position_debiasing: positionDebiasing.value,
      include_gold_labels: includeGoldLabels.value,
      cluster_id: clusterId.value.trim() || null,
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `verqua-ranking-${days.value}d.${format.value}`;
    link.click();
    URL.revokeObjectURL(url);
    ElMessage.success(t("rankingModels.exportDialog.exportStarted"));
    emit("update:modelValue", false);
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t("rankingModels.exportDialog.exportFailed"));
  } finally {
    exporting.value = false;
  }
}
</script>

<template>
  <ElDialog
    :model-value="modelValue"
    :title="t('rankingModels.exportDialog.title')"
    width="540px"
    align-center
    destroy-on-close
    data-test="ranking-export-dialog"
    @update:model-value="(val) => emit('update:modelValue', Boolean(val))"
  >
    <div class="sl-stack">
      <label class="sl-field">
        <span class="sl-field__label">{{ t("rankingModels.exportDialog.format") }}</span>
        <ElSelect :placeholder="t('common.ph.format')" v-model="format" data-test="export-format-select">
          <ElOption value="parquet" :label="t('rankingModels.exportDialog.formatParquet')" />
          <ElOption value="jsonl" :label="t('rankingModels.exportDialog.formatJsonl')" />
        </ElSelect>
      </label>

      <div class="export-grid">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rankingModels.exportDialog.days") }}</span>
          <ElSelect :placeholder="t('common.ph.days')" v-model="days">
            <ElOption
              v-for="d in [7, 14, 30, 90]"
              :key="d"
              :value="d"
              :label="t('rankingModels.trainWizard.daysOption', { days: d })"
            />
          </ElSelect>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rankingModels.exportDialog.objective") }}</span>
          <ElSelect :placeholder="t('common.ph.objective')" v-model="objectivePreset">
            <ElOption value="ctr" :label="t('rankingModels.objectives.ctr')" />
            <ElOption value="cvr" :label="t('rankingModels.objectives.cvr')" />
            <ElOption value="gmv" :label="t('rankingModels.objectives.gmv')" />
            <ElOption value="aov" :label="t('rankingModels.objectives.aov')" />
            <ElOption
              value="custom_multi_objective"
              :label="t('rankingModels.objectives.custom_multi_objective')"
            />
          </ElSelect>
        </label>
      </div>

      <label class="sl-field">
        <span class="sl-field__label">{{ t("rankingModels.exportDialog.clusterId") }}</span>
        <ElInput v-model="clusterId" data-test="export-cluster-id" />
      </label>

      <div class="sl-inline sl-wrap export-switches">
        <label class="sl-inline">
          <ElSwitch v-model="positionDebiasing" />
          <span>{{ t("rankingModels.exportDialog.positionDebiasing") }}</span>
        </label>
        <label class="sl-inline">
          <ElSwitch v-model="includeGoldLabels" />
          <span>{{ t("rankingModels.exportDialog.includeGoldLabels") }}</span>
        </label>
      </div>

      <div class="sl-inline sl-wrap">
        <ElButton
          size="small"
          :loading="healthLoading"
          data-test="export-health-btn"
          @click="loadHealth"
        >
          {{
            healthLoading
              ? t("rankingModels.exportDialog.healthChecking")
              : t("rankingModels.exportDialog.healthCheck")
          }}
        </ElButton>
      </div>

      <ElAlert
        v-if="healthError"
        type="error"
        :title="healthError"
        show-icon
        :closable="false"
        data-test="export-health-error"
      />
      <template v-if="healthStats">
        <p class="health-summary" data-test="export-health-summary">
          {{
            t("rankingModels.exportDialog.healthSummary", {
              rows: healthStats.total_rows,
              queries: healthStats.valid_queries,
              gold: healthStats.gold_label_count,
            })
          }}
        </p>
        <ElAlert
          v-for="warn in healthStats.warnings"
          :key="warn.code"
          type="warning"
          :title="warn.message"
          show-icon
          :closable="false"
          data-test="export-health-warning"
        />
      </template>
    </div>

    <template #footer>
      <div class="sl-inline">
        <ElButton @click="emit('update:modelValue', false)">
          {{ t("rankingModels.actions.close") }}
        </ElButton>
        <ElButton
          type="primary"
          :loading="exporting"
          data-test="export-download-btn"
          @click="doExport"
        >
          {{ t("rankingModels.actions.download") }}
        </ElButton>
      </div>
    </template>
  </ElDialog>
</template>

<style scoped>
.export-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.export-switches {
  gap: 20px;
}
.health-summary {
  margin: 0;
  font-size: 13px;
  color: var(--text);
}
</style>
